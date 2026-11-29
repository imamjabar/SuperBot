import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../deploy/install.sh", import.meta.url));
const dirs: string[] = [];

const SYSTEM_TOOLS = ["awk", "cat", "chmod", "dirname", "grep", "head", "mkdir", "rm", "sed", "tr"];

function resolveTool(name: string): string {
  const searchDirs = (process.env.PATH ?? "/usr/bin:/bin").split(":");
  for (const dir of searchDirs) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return `/bin/${name}`;
}

const BASH_BIN = resolveTool("bash");

function linkSystemTools(bin: string) {
  for (const name of SYSTEM_TOOLS) {
    const target = resolveTool(name);
    if (existsSync(target)) {
      symlinkSync(target, join(bin, name));
    }
  }
}

interface FixtureOptions {
  osRelease?: string;
  arch?: string;
  ramMb?: number;
  diskMb?: number;
  hasDocker?: boolean;
  hasTailscale?: boolean;
  tailscaleLoggedIn?: boolean;
  tailscaleDns?: string;
  alreadyInstalled?: boolean;
}

function fixture(opts: FixtureOptions = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "omb-install-"));
  dirs.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const osRelease = join(root, "os-release");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  linkSystemTools(bin);

  writeFileSync(
    osRelease,
    opts.osRelease ?? 'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n',
  );

  const stubs: Record<string, string> = {
    uname: `#!/bin/sh\necho "${opts.arch ?? "x86_64"}"\n`,
    free: `#!/bin/sh\nprintf "              total        used        free\\nMem:          %s        500        %s\\n" "${opts.ramMb ?? 4096}" "${opts.ramMb ?? 4096}"\n`,
    df: `#!/bin/sh\nprintf "Filesystem 1048576-blocks Used Available Capacity Mounted on\\n/dev/sda1 50000 10000 %s 20%% /\\n" "${opts.diskMb ?? 40000}"\n`,
    id: `#!/bin/sh\ncase "$1" in\n  -u) echo 1000 ;;\n  -un) echo ubuntu ;;\n  -nG) echo "${opts.hasDocker ? "ubuntu docker" : "ubuntu"}" ;;\nesac\n`,
    sudo: `#!/bin/sh\nexec "$@"\n`,
    dpkg: `#!/bin/sh\necho amd64\n`,
    git: `#!/bin/sh\nexit 0\n`,
    curl: `#!/bin/sh\nexit 0\n`,
    openssl: `#!/bin/sh\necho "deadbeef-secret-should-not-appear"\n`,
    systemctl: `#!/bin/sh\nexit 0\n`,
  };

  if (opts.hasDocker) {
    stubs.docker = `#!/bin/sh\nexit 0\n`;
  }
  if (opts.hasTailscale) {
    const dns = opts.tailscaleDns ?? "vps.tail1234.ts.net.";
    stubs.tailscale = `#!/bin/sh
case "$1" in
  ip) ${opts.tailscaleLoggedIn ? "echo 100.64.0.1; exit 0" : "exit 1"} ;;
  status) printf '{"Self":{"DNSName":"%s"}}\\n' "${dns}" ;;
esac
exit 0
`;
  }

  for (const [name, body] of Object.entries(stubs)) {
    const file = join(bin, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
  }

  if (opts.alreadyInstalled) {
    const repoDir = join(home, "SuperBot");
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    writeFileSync(join(repoDir, ".env"), "OMB_LOCAL_SECRET=existing-secret\n");
    writeFileSync(join(repoDir, "compose.override.yaml"), "services: {}\n");
  }

  const run = (args: string[] = ["--dry-run"], env: Record<string, string> = {}) =>
    spawnSync(BASH_BIN, [script, ...args], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        HOME: home,
        USER: "ubuntu",
        PATH: bin,
        SUPERBOT_OS_RELEASE: osRelease,
        ...env,
      },
    });

  return { home, run };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === "win32")("deploy/install.sh", () => {
  it("prints the full fresh-install plan in order without modifying the filesystem", () => {
    const env = fixture();
    const res = env.run(["--dry-run"]);

    expect(res.error).toBeUndefined();
    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(join(env.home, "SuperBot"))).toBe(false);

    const out = res.stdout;
    const markers = [
      "Checking system requirements",
      "✓ System ready",
      "Installing Docker",
      "docker-ce",
      "usermod -aG docker ubuntu",
      "✓ Docker ready",
      "Installing Tailscale",
      "https://tailscale.com/install.sh",
      "tailscale up",
      "✓ Tailscale ready",
      "Fetching SuperBot",
      "git clone --depth 1",
      "Configuring SuperBot",
      "create ",
      "compose.override.yaml",
      "sync web-dist branch",
      "sync server-dist branch",
      "Starting SuperBot",
      "build --pull omb",
      "up -d --no-deps --no-build --force-recreate omb",
      "up -d --no-deps --no-build --force-recreate caddy",
      "http://127.0.0.1:8080/api/health",
      "--profile whisper build whisper",
      "--profile whisper create --no-build whisper",
      "tailscale serve --bg --https=443 http://127.0.0.1:8080",
      "superbot-update.timer",
      "dist-server/openmausbot.js pair",
      "SuperBot is ready!",
      "https://<machine>.<tailnet>.ts.net",
      "On my server (VPS)",
    ];

    let prev = -1;
    for (const marker of markers) {
      const idx = out.indexOf(marker, prev + 1);
      expect(idx, `expected "${marker}" after index ${prev} in:\n${out}`).toBeGreaterThan(prev);
      prev = idx;
    }
  });

  it("never prints TS_AUTHKEY or generated secrets in dry-run output", () => {
    const secretKey = "tskey-auth-super-secret-do-not-print";
    const env = fixture();
    const res = env.run(["--dry-run"], { TS_AUTHKEY: secretKey });

    expect(res.error).toBeUndefined();
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("tailscale up --authkey=<redacted>");
    expect(res.stdout).not.toContain(secretKey);
    expect(res.stderr).not.toContain(secretKey);
    expect(res.stdout).not.toContain("deadbeef-secret-should-not-appear");
  });

  it("follows the idempotent update path on an already-installed machine", () => {
    const env = fixture({
      hasDocker: true,
      hasTailscale: true,
      tailscaleLoggedIn: true,
      tailscaleDns: "mybox.tail9999.ts.net.",
      alreadyInstalled: true,
    });
    const res = env.run(["--dry-run"]);

    expect(res.error).toBeUndefined();
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).not.toContain("docker-ce");
    expect(res.stdout).not.toContain("https://tailscale.com/install.sh");
    expect(res.stdout).not.toContain("tailscale up");
    expect(res.stdout).toContain("pull --ff-only origin main");
    expect(res.stdout).not.toContain("git clone");
    expect(res.stdout).not.toContain("secret generated via openssl");
    expect(res.stdout).not.toContain("[dry-run] create ");
    expect(res.stdout).toContain("https://mybox.tail9999.ts.net");
  });

  it("skips Tailscale and prints SSH tunnel instructions with --no-tailscale", () => {
    const env = fixture();
    const res = env.run(["--dry-run", "--no-tailscale"]);

    expect(res.error).toBeUndefined();
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).not.toContain("Installing Tailscale");
    expect(res.stdout).not.toContain("tailscale serve");
    expect(res.stdout).toContain("http://127.0.0.1:8080");
    expect(res.stdout).toContain("ssh -L 8080:127.0.0.1:8080");
  });

  it("rejects unsupported OS, arch, low RAM, and low disk, and warns under 4 GB RAM", () => {
    const badOs = fixture({ osRelease: 'ID=fedora\nVERSION_ID="40"\n' }).run(["--dry-run"]);
    expect(badOs.error).toBeUndefined();
    expect(badOs.status).not.toBe(0);
    expect(badOs.stderr).toContain("Unsupported OS");

    const badArch = fixture({ arch: "i686" }).run(["--dry-run"]);
    expect(badArch.error).toBeUndefined();
    expect(badArch.status).not.toBe(0);
    expect(badArch.stderr).toContain("Unsupported architecture");

    const lowRam = fixture({ ramMb: 1024 }).run(["--dry-run"]);
    expect(lowRam.error).toBeUndefined();
    expect(lowRam.status).not.toBe(0);
    expect(lowRam.stderr).toContain("At least 2 GB of RAM");

    const warnRam = fixture({ ramMb: 2048 }).run(["--dry-run"]);
    expect(warnRam.error).toBeUndefined();
    expect(warnRam.status, warnRam.stderr).toBe(0);
    expect(warnRam.stderr).toContain("4 GB or more is recommended");

    const lowDisk = fixture({ diskMb: 5000 }).run(["--dry-run"]);
    expect(lowDisk.error).toBeUndefined();
    expect(lowDisk.status).not.toBe(0);
    expect(lowDisk.stderr).toContain("At least 10 GB of free disk");
  });

  it("prints usage and exits 0 on --help", () => {
    const env = fixture();
    const res = env.run(["--help"]);
    expect(res.error).toBeUndefined();
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Usage: install.sh");
    expect(res.stdout).toContain("--dry-run");
    expect(res.stdout).toContain("--no-tailscale");
  });
});
