const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { SocksProxyAgent } = require('socks-proxy-agent');

const agent = new SocksProxyAgent('socks5h://127.0.0.1:9050');
const PORT = 7860;

// 記錄哪些 .onion 網域強制要求 HTTPS
const forceHttpsHosts = new Set();

function fetchOnion(targetHost, targetPath, req, res, useHttps = false) {
  const protocol = useHttps ? https : http;
  const targetUrl = `${useHttps ? 'https' : 'http'}://${targetHost}${targetPath}`;

  const headers = { ...req.headers };
  headers.host = targetHost;
  headers['accept-encoding'] = 'gzip, deflate';
  delete headers['x-forwarded-for'];
  delete headers['x-forwarded-host'];
  delete headers['x-forwarded-proto'];

  const proxyReq = protocol.request(
    targetUrl,
    {
      method: req.method,
      headers,
      agent,
      rejectUnauthorized: false,
      timeout: 60000,
    },
    (proxyRes) => {
      // 1. 攔截所有 HTTP 301/302/307/308 跳轉標頭
      if (proxyRes.headers.location) {
        let loc = proxyRes.headers.location;
        // 若網站要求從 HTTP 升級到同網域的 HTTPS，直接在後端自動改用 HTTPS 重試
        if (!useHttps && loc.startsWith(`https://${targetHost}`)) {
          forceHttpsHosts.add(targetHost);
          const newPath = loc.replace(`https://${targetHost}`, '') || '/';
          return fetchOnion(targetHost, newPath, req, res, true);
        }
        // 將任何跳轉網址強制鎖回閘道網域內
        loc = loc.replace(/^https?:\/\/([a-z2-7]+\.onion)(\/.*)?$/i, (_, host, path) => {
          return `/${host}${path || '/'}`;
        });
        proxyRes.headers.location = loc;
      }

      // 移除可能阻擋瀏覽器渲染的安全限制標頭
      delete proxyRes.headers['content-security-policy'];
      delete proxyRes.headers['x-frame-options'];
      delete proxyRes.headers['strict-transport-security'];

      const contentType = proxyRes.headers['content-type'] || '';
      const isText = /text\/html|text\/css|javascript|json/i.test(contentType);

      if (!isText) {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        return proxyRes.pipe(res);
      }

      // 2. 解壓縮並重寫網頁內容中的路徑
      let stream = proxyRes;
      const encoding = proxyRes.headers['content-encoding'];
      if (encoding === 'gzip') stream = proxyRes.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') stream = proxyRes.pipe(zlib.createInflate());

      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        let body = Buffer.concat(chunks).toString('utf8');

        // 替換所有絕對網址與根目錄相對路徑
        const onionRegex = new RegExp(`https?:\\/\\/${targetHost}`, 'gi');
        body = body
          .replace(onionRegex, `/${targetHost}`)
          .replace(new RegExp(`\\/\\/${targetHost}`, 'gi'), `/${targetHost}`)
          .replace(/(href|src|action)=["']\/(?!\/)/gi, `$1="/${targetHost}/`);

        // 注入前端點擊攔截腳本，防止 JS 動態跳轉跑出網域
        if (contentType.includes('text/html')) {
          const injectScript = `<script>
            document.addEventListener('click', function(e) {
              const a = e.target.closest('a');
              if (a && a.href) {
                try {
                  const u = new URL(a.href);
                  if (u.hostname.endsWith('.onion')) {
                    e.preventDefault();
                    window.location.href = '/' + u.hostname + u.pathname + u.search;
                  }
                } catch (_) {}
              }
            }, true);
          </script>`;
          body = body.replace(/<head>/i, `<head>${injectScript}`);
        }

        delete proxyRes.headers['content-encoding'];
        delete proxyRes.headers['content-length'];
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        res.end(body);
      });
    }
  );

  proxyReq.on('error', (err) => {
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<h3>Tor 連線中或節點無回應</h3><p>錯誤原因：${err.message}</p><p>若剛啟動容器，請等待 10 秒 Tor 連線完成後重新整理。</p>`);
  });

  req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
  // 首頁輸入介面
  if (req.url === '/' || req.url === '') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!DOCTYPE html>
      <html>
      <head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Onion Gateway</title></head>
      <body style="font-family:sans-serif; max-width:600px; margin:50px auto; padding:20px;">
        <h3>動態 Onion 存取閘道 (Node.js 版)</h3>
        <input type="text" id="u" placeholder="貼上 .onion 網址" style="width:100%; padding:10px; box-sizing:border-box; margin-bottom:10px;">
        <button onclick="go()" style="padding:10px 20px; cursor:pointer;">前往瀏覽</button>
        <script>
          function go() {
            let v = document.getElementById('u').value.trim().replace(/^https?:\\/\\//i, '');
            if (!v.includes('/')) v += '/';
            window.location.href = '/' + v;
          }
        </script>
      </body>
      </html>`);
  }

  // 解析路徑中的 .onion 變數
  const match = req.url.match(/^\/([a-z2-7]+\.onion)(\/.*)?$/i);
  if (!match) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('無效的 .onion 路徑格式');
  }

  const targetHost = match[1].toLowerCase();
  const targetPath = match[2];

  // 自動補上結尾斜線
  if (!targetPath) {
    res.writeHead(301, { Location: `/${targetHost}/` });
    return res.end();
  }

  fetchOnion(targetHost, targetPath, req, res, forceHttpsHosts.has(targetHost));
});

server.listen(PORT, () => {
  console.log(`Onion Gateway running on port ${PORT}`);
});
