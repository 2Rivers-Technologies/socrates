import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const electronViteBin = path.join(
  repoRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite',
);

function probeUnixSocket(socketPath) {
  return new Promise((resolve) => {
    const sock = net.createConnection(socketPath);
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    setTimeout(() => done(false), 300);
  });
}

async function main() {
  const env = { ...process.env };
  const extraElectronFlags = [];

  if (process.platform === 'linux') {
    if (!env.ELECTRON_OZONE_PLATFORM_HINT) {
      env.ELECTRON_OZONE_PLATFORM_HINT = 'auto';
    }

    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;

    // If neither WAYLAND_DISPLAY nor DISPLAY is inherited (e.g. tmux/herdr shell),
    // probe active local Wayland or X11 sockets on this host.
    if (!env.WAYLAND_DISPLAY && !env.DISPLAY && fs.existsSync(runtimeDir)) {
      const candidates = fs
        .readdirSync(runtimeDir)
        .filter((name) => /^wayland-\d+$/.test(name))
        .sort();
      for (const sockName of candidates) {
        if (await probeUnixSocket(path.join(runtimeDir, sockName))) {
          env.XDG_RUNTIME_DIR = runtimeDir;
          env.WAYLAND_DISPLAY = sockName;
          env.XDG_SESSION_TYPE = 'wayland';
          console.log(`[socrates] Connected to active Wayland display: ${sockName}`);
          break;
        }
      }
    }

    if (!env.WAYLAND_DISPLAY && !env.DISPLAY && fs.existsSync('/tmp/.X11-unix/X0')) {
      if (await probeUnixSocket('/tmp/.X11-unix/X0')) {
        env.DISPLAY = ':0';
        console.log('[socrates] Connected to active X11 display: :0');
      }
    }

    // When a live Wayland display is set (Hyprland/Sway/GNOME), force Ozone Wayland
    // so Electron does not fall back to X11 when DISPLAY is unset or XDG_SESSION_TYPE=tty.
    if (env.WAYLAND_DISPLAY) {
      env.XDG_SESSION_TYPE = 'wayland';
      extraElectronFlags.push('--ozone-platform=wayland', '--disable-features=Vulkan');
    }
  }

  const userArgs = process.argv.slice(2);
  const args = ['dev', ...userArgs];
  if (extraElectronFlags.length > 0) {
    if (args.includes('--')) {
      args.push(...extraElectronFlags);
    } else {
      args.push('--', ...extraElectronFlags);
    }
  }

  const child = spawn(electronViteBin, args, {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
  });

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}

void main();
