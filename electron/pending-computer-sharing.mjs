import nodeFs from "node:fs";
import nodePath from "node:path";
import { validateSharedFolders } from "./computer-sharing.mjs";

function parsePending(raw) {
  if (!raw || raw.version !== 1 || !raw.pending || typeof raw.pending !== "object" || Array.isArray(raw.pending)) {
    return {};
  }
  const records = {};
  for (const [id, entry] of Object.entries(raw.pending)) {
    if (typeof id !== "string" || !id || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (!Array.isArray(entry.folders) || typeof entry.terminal !== "boolean") continue;
    records[id] = { folders: entry.folders, terminal: entry.terminal, computer: false };
  }
  return records;
}

/**
 * Persists pending computer-sharing grants per remote environment id until sign-in completes.
 * @param {{ file: string, validate?: typeof validateSharedFolders, fs?: typeof import("node:fs"), path?: typeof import("node:path") }} options
 */
export function createPendingComputerSharing({ file, validate = validateSharedFolders, fs = nodeFs, path = nodePath }) {
  let records = {};
  try {
    records = parsePending(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {}

  const store = (next) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, pending: next }), { mode: 0o600 });
      fs.chmodSync(temporary, 0o600);
      fs.renameSync(temporary, file);
      records = next;
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch {}
      throw error;
    }
  };

  const remove = (id) => {
    if (!Object.hasOwn(records, id)) return;
    const next = { ...records };
    delete next[id];
    store(next);
  };

  return {
    has: (id) => Object.hasOwn(records, id),
    get: (id) => (Object.hasOwn(records, id) ? records[id] : null),
    async queue(id, input) {
      const folders = await validate(input?.folders ?? []);
      const grant = { folders, terminal: input?.terminal === true, computer: false };
      if (!grant.folders.length && !grant.terminal) {
        throw new Error("Choose at least one folder or capability to share");
      }
      store({ ...records, [id]: grant });
      return grant;
    },
    delete: remove,
    async apply(env, { sharing, log = () => {} }) {
      const queued = Object.hasOwn(records, env.id) ? records[env.id] : null;
      if (!queued) return false;
      try {
        const info = await sharing.identity(env);
        const folders = await validate(queued.folders);
        await sharing.save(env, { folders, terminal: queued.terminal, computer: false }, info);
        remove(env.id);
        return true;
      } catch (error) {
        log(`pending computer sharing apply failed for ${env.id}: ${error?.message ?? error}`);
        return false;
      }
    },
  };
}
