'use strict';

// Просмотр окна в браузере с демо-данными: npm run preview
const fs = require('fs');
const http = require('http');
const path = require('path');

const base = path.join(__dirname, '..', 'src', 'renderer');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const port = Number(process.env.PORT) || 4173;

http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = name === '/mock.js' ? path.join(__dirname, 'mock.js') : path.join(base, name === '/' ? 'index.html' : name);
  if (!file.startsWith(base) && name !== '/mock.js') {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (e, data) => {
    if (e) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(path.basename(file) === 'index.html' ? data.toString().replace('<script src="ui.js">', '<script src="mock.js"></script>\n<script src="ui.js">') : data);
  });
}).listen(port, '0.0.0.0', () => console.log(`http://localhost:${port}`));
