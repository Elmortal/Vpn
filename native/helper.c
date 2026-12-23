// Помощник Vantage: системный прокси Windows и уборка после сбоев.
//
// Живёт рядом с основной программой и слушает команды из stdin (поля через
// табуляцию, UTF-8). Когда основная программа исчезает (в том числе при
// падении или снятии задачи), stdin закрывается: помощник возвращает прежние
// настройки прокси и завершает ядро. Без этого компьютер остался бы
// с прокси, который никуда не ведёт, то есть без интернета.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wininet.h>
#include <shellapi.h>
#include <ras.h>
#include <raserror.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define FLAGS_UI 10 // INTERNET_PER_CONN_FLAGS_UI, есть с IE8
#define MAX_RAS 32
#define MAX_TRACKED 16
#define MAX_FIELDS 8
#define STATE_KEY L"Software\\Vantage\\ProxyRestore"
#define RUNONCE_KEY L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce"
#define RUNONCE_NAME L"VantageProxyRestore"

typedef struct {
    WCHAR name[RAS_MaxEntryName + 1]; // пусто = обычное подключение (LAN)
    DWORD flags;
    WCHAR *server;
    WCHAR *bypass;
    WCHAR *pac;
} ProxyState;

typedef struct {
    DWORD pid;
    HANDLE handle;
} Tracked;

static ProxyState g_saved[MAX_RAS + 1];
static int g_savedCount = 0;
static Tracked g_tracked[MAX_TRACKED];

// ---------- строки ----------

static WCHAR *dupW(const WCHAR *s) {
    if (!s) s = L"";
    size_t n = wcslen(s) + 1;
    WCHAR *r = malloc(n * sizeof(WCHAR));
    if (r) memcpy(r, s, n * sizeof(WCHAR));
    return r;
}

static WCHAR *toWide(const char *s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    WCHAR *r = calloc(n > 0 ? n : 1, sizeof(WCHAR));
    if (r && n > 0) MultiByteToWideChar(CP_UTF8, 0, s, -1, r, n);
    return r;
}

static void writeRaw(const char *s, DWORD n) {
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    DWORD done;
    while (n && WriteFile(out, s, n, &done, NULL) && done) {
        s += done;
        n -= done;
    }
}

static void say(const char *s) { writeRaw(s, (DWORD)strlen(s)); }

static void sayW(const WCHAR *s) {
    int n = WideCharToMultiByte(CP_UTF8, 0, s, -1, NULL, 0, NULL, NULL);
    if (n <= 1) return;
    char *b = malloc(n);
    if (!b) return;
    WideCharToMultiByte(CP_UTF8, 0, s, -1, b, n, NULL, NULL);
    for (char *p = b; *p; p++) if (*p == '\t' || *p == '\n' || *p == '\r') *p = ' ';
    say(b);
    free(b);
}

static void sayNum(DWORD v) {
    char b[16];
    _ultoa_s(v, b, sizeof b, 10);
    say(b);
}

static void replyErr(DWORD code) {
    say("err\t");
    sayNum(code);
    say("\n");
}

// ---------- прокси ----------

static WCHAR *takeGlobal(LPWSTR s) {
    WCHAR *r = dupW(s);
    if (s) GlobalFree(s);
    return r;
}

static BOOL queryProxy(const WCHAR *conn, ProxyState *st) {
    INTERNET_PER_CONN_OPTIONW o[4];
    INTERNET_PER_CONN_OPTION_LISTW list;
    DWORD size = sizeof list;
    for (int attempt = 0; attempt < 2; attempt++) {
        ZeroMemory(o, sizeof o);
        o[0].dwOption = attempt ? INTERNET_PER_CONN_FLAGS : FLAGS_UI;
        o[1].dwOption = INTERNET_PER_CONN_PROXY_SERVER;
        o[2].dwOption = INTERNET_PER_CONN_PROXY_BYPASS;
        o[3].dwOption = INTERNET_PER_CONN_AUTOCONFIG_URL;
        ZeroMemory(&list, sizeof list);
        list.dwSize = sizeof list;
        list.pszConnection = (conn && *conn) ? (LPWSTR)conn : NULL;
        list.dwOptionCount = 4;
        list.pOptions = o;
        size = sizeof list;
        if (InternetQueryOptionW(NULL, INTERNET_OPTION_PER_CONNECTION_OPTION, &list, &size)) {
            st->flags = o[0].Value.dwValue;
            st->server = takeGlobal(o[1].Value.pszValue);
            st->bypass = takeGlobal(o[2].Value.pszValue);
            st->pac = takeGlobal(o[3].Value.pszValue);
            wcsncpy_s(st->name, RAS_MaxEntryName + 1, conn ? conn : L"", _TRUNCATE);
            return TRUE;
        }
    }
    return FALSE;
}

static BOOL applyProxy(const WCHAR *conn, DWORD flags, const WCHAR *server, const WCHAR *bypass, const WCHAR *pac) {
    INTERNET_PER_CONN_OPTIONW o[4];
    INTERNET_PER_CONN_OPTION_LISTW list;
    ZeroMemory(o, sizeof o);
    o[0].dwOption = INTERNET_PER_CONN_FLAGS;
    o[0].Value.dwValue = flags | PROXY_TYPE_DIRECT;
    o[1].dwOption = INTERNET_PER_CONN_PROXY_SERVER;
    o[1].Value.pszValue = (LPWSTR)(server ? server : L"");
    o[2].dwOption = INTERNET_PER_CONN_PROXY_BYPASS;
    o[2].Value.pszValue = (LPWSTR)(bypass ? bypass : L"");
    o[3].dwOption = INTERNET_PER_CONN_AUTOCONFIG_URL;
    o[3].Value.pszValue = (LPWSTR)(pac ? pac : L"");
    ZeroMemory(&list, sizeof list);
    list.dwSize = sizeof list;
    list.pszConnection = (conn && *conn) ? (LPWSTR)conn : NULL;
    list.dwOptionCount = 4;
    list.pOptions = o;
    return InternetSetOptionW(NULL, INTERNET_OPTION_PER_CONNECTION_OPTION, &list, sizeof list);
}

static void notifyProxy(void) {
    InternetSetOptionW(NULL, INTERNET_OPTION_SETTINGS_CHANGED, NULL, 0);
    InternetSetOptionW(NULL, INTERNET_OPTION_REFRESH, NULL, 0);
}

static void freeState(ProxyState *s) {
    free(s->server);
    free(s->bypass);
    free(s->pac);
    ZeroMemory(s, sizeof *s);
}

// PPPoE и модемные подключения держат настройки прокси отдельно от LAN.
static int rasNames(RASENTRYNAMEW *out, int max) {
    HMODULE m = LoadLibraryW(L"rasapi32.dll");
    if (!m) return 0;
    typedef DWORD(WINAPI * EnumFn)(LPCWSTR, LPCWSTR, LPRASENTRYNAMEW, LPDWORD, LPDWORD);
    EnumFn fn = (EnumFn)(void *)GetProcAddress(m, "RasEnumEntriesW");
    int n = 0;
    if (fn) {
        DWORD cb = sizeof(RASENTRYNAMEW) * max, count = 0;
        out[0].dwSize = sizeof(RASENTRYNAMEW);
        if (fn(NULL, NULL, out, &cb, &count) == ERROR_SUCCESS) n = (int)count;
    }
    FreeLibrary(m);
    return n > max ? max : n;
}

static void dropSaved(void) {
    for (int i = 0; i < g_savedCount; i++) freeState(&g_saved[i]);
    g_savedCount = 0;
}

static void saveAll(const WCHAR *ours) {
    static RASENTRYNAMEW ras[MAX_RAS];
    if (g_savedCount) return;
    int n = rasNames(ras, MAX_RAS);
    for (int i = -1; i < n; i++) {
        ProxyState *s = &g_saved[g_savedCount];
        if (!queryProxy(i < 0 ? L"" : ras[i].szEntryName, s)) continue;
        // Наш же адрес мог остаться после отключения питания.
        if (s->server && !_wcsicmp(s->server, ours)) {
            s->flags = PROXY_TYPE_DIRECT;
            s->server[0] = 0;
            if (s->bypass) s->bypass[0] = 0;
        }
        g_savedCount++;
    }
}

// Если питание пропадёт, stdin никто не закроет и прокси останется включённым.
// Поэтому прежние настройки лежат в реестре, а RunOnce вернёт их при входе.
static void setStr(HKEY k, const WCHAR *name, const WCHAR *v) {
    if (!v) v = L"";
    RegSetValueExW(k, name, 0, REG_SZ, (const BYTE *)v, (DWORD)((wcslen(v) + 1) * sizeof(WCHAR)));
}

static void armRestore(const WCHAR *ours, const ProxyState *s) {
    HKEY k;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, STATE_KEY, 0, NULL, 0, KEY_WRITE, NULL, &k, NULL) != ERROR_SUCCESS) return;
    DWORD flags = s ? s->flags : PROXY_TYPE_DIRECT;
    setStr(k, L"ours", ours);
    RegSetValueExW(k, L"flags", 0, REG_DWORD, (const BYTE *)&flags, sizeof flags);
    setStr(k, L"server", s ? s->server : L"");
    setStr(k, L"bypass", s ? s->bypass : L"");
    setStr(k, L"pac", s ? s->pac : L"");
    RegCloseKey(k);

    WCHAR exe[MAX_PATH], cmd[MAX_PATH + 16];
    DWORD n = GetModuleFileNameW(NULL, exe, MAX_PATH);
    if (!n || n >= MAX_PATH) return;
    swprintf(cmd, MAX_PATH + 16, L"\"%ls\" --undo", exe);
    if (RegCreateKeyExW(HKEY_CURRENT_USER, RUNONCE_KEY, 0, NULL, 0, KEY_WRITE, NULL, &k, NULL) == ERROR_SUCCESS) {
        setStr(k, RUNONCE_NAME, cmd);
        RegCloseKey(k);
    }
}

static void disarmRestore(void) {
    HKEY k;
    RegDeleteKeyW(HKEY_CURRENT_USER, STATE_KEY);
    if (RegOpenKeyExW(HKEY_CURRENT_USER, RUNONCE_KEY, 0, KEY_WRITE, &k) == ERROR_SUCCESS) {
        RegDeleteValueW(k, RUNONCE_NAME);
        RegCloseKey(k);
    }
}

static void restoreAll(void) {
    disarmRestore();
    if (!g_savedCount) return;
    for (int i = 0; i < g_savedCount; i++) {
        ProxyState *s = &g_saved[i];
        applyProxy(s->name, s->flags, s->server, s->bypass, s->pac);
    }
    notifyProxy();
    dropSaved();
}

static void cmdProxy(char **f, int n) {
    if (n < 3) {
        replyErr(ERROR_INVALID_PARAMETER);
        return;
    }
    WCHAR *server = toWide(f[1]), *bypass = toWide(f[2]);
    saveAll(server);
    armRestore(server, g_savedCount ? &g_saved[0] : NULL);
    BOOL ok = TRUE;
    DWORD code = 0;
    if (!g_savedCount) ok = applyProxy(NULL, PROXY_TYPE_PROXY, server, bypass, L"");
    for (int i = 0; i < g_savedCount; i++) {
        BOOL r = applyProxy(g_saved[i].name, PROXY_TYPE_PROXY, server, bypass, g_saved[i].pac);
        if (!r && !g_saved[i].name[0]) {
            ok = FALSE;
            code = GetLastError();
        }
    }
    notifyProxy();
    if (!ok) {
        replyErr(code);
    } else {
        ProxyState empty;
        ZeroMemory(&empty, sizeof empty);
        ProxyState *s = g_savedCount ? &g_saved[0] : &empty;
        say("ok\t");
        sayNum(s->flags);
        say("\t");
        if (s->server) sayW(s->server);
        say("\t");
        if (s->bypass) sayW(s->bypass);
        say("\t");
        if (s->pac) sayW(s->pac);
        say("\n");
    }
    free(server);
    free(bypass);
}

// После внезапного выключения: если прокси до сих пор наш, вернуть прежний.
static int restoreIfOurs(const WCHAR *ours, DWORD flags, const WCHAR *server, const WCHAR *bypass, const WCHAR *pac) {
    static RASENTRYNAMEW ras[MAX_RAS];
    int changed = 0;
    int count = rasNames(ras, MAX_RAS);
    for (int i = -1; i < count; i++) {
        ProxyState cur;
        ZeroMemory(&cur, sizeof cur);
        const WCHAR *name = i < 0 ? L"" : ras[i].szEntryName;
        if (!queryProxy(name, &cur)) continue;
        if (cur.server && !_wcsicmp(cur.server, ours)) {
            if (i < 0) applyProxy(name, flags, server, bypass, pac);
            else applyProxy(name, PROXY_TYPE_DIRECT, L"", L"", cur.pac);
            changed = 1;
        }
        freeState(&cur);
    }
    if (changed) notifyProxy();
    return changed;
}

static void cmdRestore(char **f, int n) {
    if (n < 6) {
        replyErr(ERROR_INVALID_PARAMETER);
        return;
    }
    WCHAR *ours = toWide(f[1]), *server = toWide(f[3]), *bypass = toWide(f[4]), *pac = toWide(f[5]);
    int changed = restoreIfOurs(ours, (DWORD)strtoul(f[2], NULL, 10), server, bypass, pac);
    disarmRestore();
    say(changed ? "ok\t1\n" : "ok\t0\n");
    free(ours);
    free(server);
    free(bypass);
    free(pac);
}

// Запуск из RunOnce при входе в систему.
static void undoFromRegistry(void) {
    static WCHAR v[4][8192];
    static const WCHAR *names[4] = {L"ours", L"server", L"bypass", L"pac"};
    HKEY k;
    DWORD flags = PROXY_TYPE_DIRECT, cb = sizeof flags;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, STATE_KEY, 0, KEY_READ, &k) != ERROR_SUCCESS) return;
    RegQueryValueExW(k, L"flags", NULL, NULL, (LPBYTE)&flags, &cb);
    for (int i = 0; i < 4; i++) {
        cb = sizeof v[i] - sizeof(WCHAR);
        if (RegQueryValueExW(k, names[i], NULL, NULL, (LPBYTE)v[i], &cb) != ERROR_SUCCESS) v[i][0] = 0;
    }
    RegCloseKey(k);
    if (v[0][0]) restoreIfOurs(v[0], flags, v[1], v[2], v[3]);
    disarmRestore();
}

static void cmdQuery(void) {
    ProxyState s;
    ZeroMemory(&s, sizeof s);
    if (!queryProxy(L"", &s)) {
        replyErr(GetLastError());
        return;
    }
    say("ok\t");
    sayNum(s.flags);
    say("\t");
    sayW(s.server);
    say("\t");
    sayW(s.bypass);
    say("\n");
    freeState(&s);
}

// ---------- процессы ----------

static Tracked *findTracked(DWORD pid) {
    for (int i = 0; i < MAX_TRACKED; i++) if (g_tracked[i].handle && g_tracked[i].pid == pid) return &g_tracked[i];
    return NULL;
}

static void sweepTracked(void) {
    for (int i = 0; i < MAX_TRACKED; i++) {
        if (g_tracked[i].handle && WaitForSingleObject(g_tracked[i].handle, 0) == WAIT_OBJECT_0) {
            CloseHandle(g_tracked[i].handle);
            ZeroMemory(&g_tracked[i], sizeof g_tracked[i]);
        }
    }
}

static void cmdTrack(DWORD pid) {
    sweepTracked();
    HANDLE h = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pid);
    if (!h) {
        replyErr(GetLastError());
        return;
    }
    for (int i = 0; i < MAX_TRACKED; i++) {
        if (!g_tracked[i].handle) {
            g_tracked[i].pid = pid;
            g_tracked[i].handle = h;
            say("ok\n");
            return;
        }
    }
    CloseHandle(h);
    replyErr(ERROR_NOT_ENOUGH_MEMORY);
}

static BOOL WINAPI ignoreConsole(DWORD type) {
    (void)type;
    return TRUE;
}

// Ctrl+Break в скрытую консоль ядра: так оно закрывается само и возвращает
// сетевые настройки. TerminateProcess этого не даёт. Ctrl+C не годится: его
// запрет процессы наследуют от того, кто запустил программу.
static BOOL interruptProcess(DWORD pid, DWORD wait) {
    Tracked *t = findTracked(pid);
    if (!t) return FALSE;
    FreeConsole();
    if (!AttachConsole(pid)) return FALSE;
    SetConsoleCtrlHandler(ignoreConsole, TRUE);
    BOOL sent = GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, 0);
    BOOL gone = sent && WaitForSingleObject(t->handle, wait) == WAIT_OBJECT_0;
    FreeConsole();
    SetConsoleCtrlHandler(ignoreConsole, FALSE);
    return gone;
}

static void cmdRunAs(char **f, int n) {
    if (n < 4) {
        replyErr(ERROR_INVALID_PARAMETER);
        return;
    }
    WCHAR *exe = toWide(f[1]), *args = toWide(f[2]), *dir = toWide(f[3]);
    SHELLEXECUTEINFOW si;
    ZeroMemory(&si, sizeof si);
    si.cbSize = sizeof si;
    si.fMask = SEE_MASK_NOASYNC;
    si.lpVerb = L"runas";
    si.lpFile = exe;
    si.lpParameters = args;
    si.lpDirectory = dir;
    si.nShow = SW_SHOWNORMAL;
    if (ShellExecuteExW(&si)) say("ok\n");
    else replyErr(GetLastError());
    free(exe);
    free(args);
    free(dir);
}

// ---------- сведения о системе ----------

static BOOL isElevated(void) {
    HANDLE t;
    TOKEN_ELEVATION e;
    DWORD n;
    BOOL r = FALSE;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) {
        if (GetTokenInformation(t, TokenElevation, &e, sizeof e, &n)) r = e.TokenIsElevated != 0;
        CloseHandle(t);
    }
    return r;
}

static void hello(void) {
    RTL_OSVERSIONINFOW v;
    ZeroMemory(&v, sizeof v);
    v.dwOSVersionInfoSize = sizeof v;
    typedef LONG(WINAPI * VerFn)(PRTL_OSVERSIONINFOW);
    VerFn fn = (VerFn)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
    if (fn) fn(&v);
    WCHAR guid[64] = L"";
    DWORD cb = sizeof guid - sizeof(WCHAR);
    HKEY k;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Cryptography", 0, KEY_READ | KEY_WOW64_64KEY, &k) == ERROR_SUCCESS) {
        RegQueryValueExW(k, L"MachineGuid", NULL, NULL, (LPBYTE)guid, &cb);
        RegCloseKey(k);
    }
    say(isElevated() ? "ready\t1\t" : "ready\t0\t");
    sayNum(v.dwMajorVersion);
    say(".");
    sayNum(v.dwMinorVersion);
    say(".");
    sayNum(v.dwBuildNumber);
    say("\t");
    sayW(guid);
    say("\n");
}

// ---------- разбор команд ----------

static BOOL handle(char *line) {
    char *f[MAX_FIELDS];
    int n = 0;
    char *p = line;
    f[n++] = p;
    while (*p && n < MAX_FIELDS) {
        if (*p == '\t') {
            *p = 0;
            f[n++] = p + 1;
        }
        p++;
    }
    if (!strcmp(f[0], "proxy")) cmdProxy(f, n);
    else if (!strcmp(f[0], "unproxy")) {
        restoreAll();
        say("ok\n");
    } else if (!strcmp(f[0], "restore")) cmdRestore(f, n);
    else if (!strcmp(f[0], "query")) cmdQuery();
    else if (!strcmp(f[0], "track") && n > 1) cmdTrack((DWORD)strtoul(f[1], NULL, 10));
    else if (!strcmp(f[0], "interrupt") && n > 1) say(interruptProcess((DWORD)strtoul(f[1], NULL, 10), 4000) ? "ok\t1\n" : "ok\t0\n");
    else if (!strcmp(f[0], "runas")) cmdRunAs(f, n);
    else if (!strcmp(f[0], "quit")) return FALSE;
    else replyErr(ERROR_INVALID_FUNCTION);
    return TRUE;
}

static void cleanup(void) {
    restoreAll();
    sweepTracked();
    for (int i = 0; i < MAX_TRACKED; i++) {
        if (!g_tracked[i].handle) continue;
        if (!interruptProcess(g_tracked[i].pid, 2500)) TerminateProcess(g_tracked[i].handle, 1);
        CloseHandle(g_tracked[i].handle);
        g_tracked[i].handle = NULL;
    }
}

int wmain(int argc, WCHAR **argv) {
    if (argc > 1 && !wcscmp(argv[1], L"--undo")) {
        undoFromRegistry();
        return 0;
    }
    // При завершении работы Windows закрывать нас в числе последних.
    SetProcessShutdownParameters(0x100, SHUTDOWN_NORETRY);
    hello();

    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    size_t cap = 8192, len = 0;
    char *buf = malloc(cap);
    BOOL go = buf != NULL;
    while (go) {
        if (len + 4096 > cap) {
            char *bigger = cap < (1u << 20) ? realloc(buf, cap * 2) : NULL;
            if (!bigger) break;
            buf = bigger;
            cap *= 2;
        }
        DWORD got = 0;
        if (!ReadFile(in, buf + len, 4095, &got, NULL) || !got) break;
        len += got;
        size_t start = 0;
        for (size_t i = 0; i < len && go; i++) {
            if (buf[i] != '\n') continue;
            buf[i] = 0;
            if (i > start && buf[i - 1] == '\r') buf[i - 1] = 0;
            go = handle(buf + start);
            start = i + 1;
        }
        memmove(buf, buf + start, len - start);
        len -= start;
    }
    cleanup();
    free(buf);
    return 0;
}
