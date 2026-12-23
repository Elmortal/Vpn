//! Совместимое с текущей Volna хранилище настроек.
use serde::{Deserialize, Serialize};
use std::{fs, io, path::PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub mode: String, pub port: u16, pub allow_lan: bool, pub ipv6: bool, pub dns: String,
    pub fragment: bool, pub route: String, pub block_ads: bool,
    pub rules_proxy: String, pub rules_direct: String, pub rules_block: String,
    pub auto_connect: bool, pub close_to_tray: bool, pub auto_update: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self { mode:"proxy".into(), port:10808, allow_lan:false, ipv6:false, dns:String::new(),
            fragment:false, route:"all".into(), block_ads:false, rules_proxy:String::new(),
            rules_direct:String::new(), rules_block:String::new(), auto_connect:false,
            close_to_tray:true, auto_update:true }
    }
}
impl Settings {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.mode != "proxy" && self.mode != "tun" { return Err("unsupported mode"); }
        if !(1024..=65535).contains(&self.port) { return Err("port must be 1024..65535"); }
        if !["all","ru","blocked"].contains(&self.route.as_str()) { return Err("unsupported route"); }
        if self.dns.len()>2000 || self.rules_proxy.len()>200_000 || self.rules_direct.len()>200_000 || self.rules_block.len()>200_000 { return Err("settings field is too long"); }
        Ok(())
    }
}
pub struct SettingsFile { path: PathBuf }
impl SettingsFile {
    pub fn new(path: impl Into<PathBuf>) -> Self { Self { path:path.into() } }
    pub fn load(&self) -> Settings {
        let backup=PathBuf::from(format!("{}.bak",self.path.display()));
        for candidate in [&self.path,&backup] {
            if let Ok(data)=fs::read(candidate) {
                if let Ok(value)=serde_json::from_slice::<Settings>(&data) {
                    if value.validate().is_ok() { return value; }
                }
            }
        }
        Settings::default()
    }
    pub fn save(&self,value:&Settings)->io::Result<()> {
        value.validate().map_err(|e|io::Error::new(io::ErrorKind::InvalidInput,e))?;
        if let Some(parent)=self.path.parent(){fs::create_dir_all(parent)?;}
        let tmp=self.path.with_extension("json.tmp");
        let backup=PathBuf::from(format!("{}.bak",self.path.display()));
        let bytes=serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
        let mut file=fs::File::create(&tmp)?;
        use std::io::Write;
        file.write_all(&bytes)?; file.sync_all()?;
        if self.path.exists(){let _=fs::copy(&self.path,backup);}
        #[cfg(windows)] {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_REPLACE_EXISTING,MOVEFILE_WRITE_THROUGH};
            let from:Vec<u16>=tmp.as_os_str().encode_wide().chain(Some(0)).collect();
            let to:Vec<u16>=self.path.as_os_str().encode_wide().chain(Some(0)).collect();
            let ok=unsafe{MoveFileExW(from.as_ptr(),to.as_ptr(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH)};
            if ok==0{return Err(io::Error::last_os_error());}
        }
        #[cfg(not(windows))] fs::rename(&tmp,&self.path)?;
        Ok(())
    }
}
#[cfg(test)] mod tests {
    use super::*;
    #[test] fn defaults_validate_and_roundtrip(){let s=Settings::default();assert!(s.validate().is_ok());let b=serde_json::to_vec(&s).unwrap();assert_eq!(s,serde_json::from_slice::<Settings>(&b).unwrap());}
    #[test] fn invalid_port_is_rejected(){let mut s=Settings::default();s.port=80;assert_eq!(s.validate(),Err("port must be 1024..65535"));}
}
