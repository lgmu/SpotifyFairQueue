import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

async function readOptional(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

// Keep the key outside the party data directory so a data backup alone
// cannot be used to sign in. Generate it only when saving a login.
async function loadOrCreateKey(path) {
  const existing = await readOptional(path);
  if (existing) return existing;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  try {
    await writeFile(path, key, { flag: "wx", mode: 0o600, flush: true });
    return key;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return readFile(path);
  }
}

export function spotifyCredentials(
  client,
  dbPath,
  keyPath = process.env.FAIRQUEUE_KEY_FILE ||
    join(homedir(), ".spotify-fairqueue", "login.key"),
) {
  const file = join(dirname(dbPath), "spotify-login.enc");
  const context = Buffer.from(client);
  // Layout: 12-byte nonce, 16-byte authentication tag, encrypted JSON.
  return {
    async read() {
      const data = await readOptional(file);
      if (!data) return null;
      if (data.length <= 28) throw new Error("Incomplete Spotify login.");
      const key = await readFile(keyPath);
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(context);
      cipher.setAuthTag(data.subarray(12, 28));
      const plain = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
      return JSON.parse(plain.toString("utf8"));
    },
    async write(data) {
      const key = await loadOrCreateKey(keyPath);
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(context);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
      const record = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
      // Replace the previous login only after the new record is complete.
      const temp = file + "." + randomUUID();
      try {
        await writeFile(temp, record, { flag: "wx", mode: 0o600, flush: true });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    },
    async clear() {
      await rm(file, { force: true });
    },
  };
}
