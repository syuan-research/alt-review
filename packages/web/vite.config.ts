import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);

function pdfjsOfflineAssetsPlugin(): Plugin {
  const pkgDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const mimeByExt: Record<string, string> = {
    ".mjs": "text/javascript; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".bcmap": "application/octet-stream",
    ".pfb": "application/octet-stream",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".icc": "application/octet-stream",
  };

  return {
    name: "alt-review-pdfjs-offline-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const rawUrl = (req.url ?? "/").split("?")[0];
        const rel = decodeURIComponent(rawUrl).replace(/^\/+/, "");
        const srcPath =
          rel === "pdf.worker.min.mjs"
            ? path.join(pkgDir, "build", "pdf.worker.min.mjs")
            : path.join(pkgDir, rel);
        const normalizedRoot = path.resolve(pkgDir) + path.sep;
        const resolved = path.resolve(srcPath);
        if (!resolved.startsWith(normalizedRoot) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          next();
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.setHeader("Content-Type", mimeByExt[ext] ?? "application/octet-stream");
        fs.createReadStream(resolved).pipe(res);
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, "dist", "pdfjs");
      fs.mkdirSync(outDir, { recursive: true });
      fs.copyFileSync(
        path.join(pkgDir, "build", "pdf.worker.min.mjs"),
        path.join(outDir, "pdf.worker.min.mjs"),
      );
      for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
        const src = path.join(pkgDir, dir);
        if (fs.existsSync(src)) {
          fs.cpSync(src, path.join(outDir, dir), { recursive: true });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsOfflineAssetsPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4318",
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
