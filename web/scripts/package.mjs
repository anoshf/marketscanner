import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../dist", import.meta.url));
const output = fileURLToPath(new URL("../../releases", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "momentum-build-"));
const html = readFileSync(join(source, "index.html"), "utf8");
mkdirSync(output, { recursive: true });

try {
  const desktop = html
    .replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/, (_, path) => {
      const script = readFileSync(join(source, path), "utf8").replace(/<\/script/gi, "<\\/script");
      return `<script type="module">${script}</script>`;
    })
    .replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/, (_, path) =>
      `<style>${readFileSync(join(source, path), "utf8")}</style>`);
  if (desktop === html || /<(?:script|link)[^>]+\.\/assets\//.test(desktop))
    throw new Error("The desktop build still references external assets.");
  writeFileSync(join(output, "v1-desktop.html"), desktop);

  for (const [platform, instructions] of [
    ["v2-android-tablet", "Open the hosted URL in Chrome on your tablet. Choose Install app or Add to Home screen from Chrome’s menu."],
    ["v3-ios", "Open the hosted URL in Safari. Tap Share, then Add to Home Screen. Enable Open as Web App if Safari offers it."],
  ]) {
    const directory = join(temporary, platform);
    cpSync(source, directory, { recursive: true });
    const assets = readdirSync(join(directory, "assets")).map((file) => `./assets/${file}`);
    const manifest = {
      id: "./", name: "Momentum Scanner", short_name: "Momentum", start_url: "./",
      scope: "./", display: "standalone", theme_color: "#f5f7fb", background_color: "#f5f7fb",
      icons: [192, 512].map((size) => ({ src: `./icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
    };
    const files = ["./index.html", "./manifest.webmanifest", "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png", ...assets];
    const mobile = html.replace("</head>", `  <link rel="manifest" href="./manifest.webmanifest">
    <link rel="apple-touch-icon" href="./apple-touch-icon.png">
    <meta name="apple-mobile-web-app-capable" content="yes">
  </head>`).replace("</body>", `  <script>
      if ("serviceWorker" in navigator) {
        window.addEventListener("load", () => {
          navigator.serviceWorker.register("./sw.js").catch((error) => console.warn("Offline app shell unavailable.", error));
        });
      }
    </script>
  </body>`);
    writeFileSync(join(directory, "index.html"), mobile);
    writeFileSync(join(directory, "manifest.webmanifest"), JSON.stringify(manifest, null, 2));
    const worker = readFileSync(new URL("./service-worker.js", import.meta.url), "utf8");
    const digest = createHash("sha256").update(worker);
    for (const file of files) digest.update(readFileSync(join(directory, file)));
    writeFileSync(join(directory, "sw.js"),
      `const version = "${digest.digest("hex").slice(0, 16)}";\nconst files = ${JSON.stringify(files)};\n${worker}`);
    writeFileSync(join(directory, "INSTALL.txt"), [
      "Extract this ZIP and publish its contents to any HTTPS static host.", instructions,
      "The same URL works in the browser. Live scans require internet and run while the app is open.",
    ].join("\n") + "\n");
    const archive = join(temporary, `${platform}.zip`);
    execFileSync("zip", ["-qr", archive, "."], { cwd: directory });
    cpSync(archive, join(output, `${platform}.zip`));
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
