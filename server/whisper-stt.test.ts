import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { transcribe, whisperConfigured, WhisperError } from "./whisper-stt.ts";

function startServer(handler: http.RequestListener): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

describe("whisper-stt", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length) await closeServer(servers.pop()!);
  });

  it("checks whether OMB_WHISPER_URL is configured", () => {
    expect(whisperConfigured({ OMB_WHISPER_URL: "http://whisper:8080" })).toBe(true);
    expect(whisperConfigured({ OMB_WHISPER_URL: "   " })).toBe(false);
    expect(whisperConfigured({})).toBe(false);
  });

  it("posts multipart form-data with language auto by default and trims the returned text", async () => {
    let method = "";
    let urlPath = "";
    let contentType = "";
    let bodyText = "";
    const { server, url } = await startServer(async (req, res) => {
      method = req.method ?? "";
      urlPath = req.url ?? "";
      contentType = String(req.headers["content-type"] ?? "");
      bodyText = (await readRawBody(req)).toString("utf8");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "  hello from whisper  \n" }));
    });
    servers.push(server);

    const text = await transcribe(Buffer.from("RIFFfakewav"), "audio/wav", undefined, { baseUrl: url });
    expect(text).toBe("hello from whisper");
    expect(method).toBe("POST");
    expect(urlPath).toBe("/inference");
    expect(contentType).toContain("multipart/form-data");
    expect(bodyText).toContain('name="file"; filename="speech.wav"');
    expect(bodyText).toContain("RIFFfakewav");
    expect(bodyText).toContain('name="response_format"\r\n\r\njson');
    expect(bodyText).toContain('name="temperature"\r\n\r\n0');
    expect(bodyText).toContain('name="language"\r\n\r\nauto');
  });

  it("passes an explicit language when given", async () => {
    let bodyText = "";
    const { server, url } = await startServer(async (req, res) => {
      bodyText = (await readRawBody(req)).toString("utf8");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "halo" }));
    });
    servers.push(server);

    const text = await transcribe(Buffer.from("RIFF"), "audio/wav", "id", { baseUrl: url });
    expect(text).toBe("halo");
    expect(bodyText).toContain('name="language"\r\n\r\nid');
  });

  it("maps timeouts to a typed WhisperError", async () => {
    const { server, url } = await startServer((_req, _res) => {
      // Hold connection open until the client aborts on timeout.
    });
    servers.push(server);

    await expect(
      transcribe(Buffer.from("RIFF"), "audio/wav", undefined, { baseUrl: url, timeoutMs: 50 }),
    ).rejects.toMatchObject({ name: "WhisperError", code: "timeout" });
  });

  it("maps unreachable hosts and non-2xx responses to typed WhisperError", async () => {
    const { server, url } = await startServer((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("loading model");
    });
    servers.push(server);

    let caught: unknown;
    try {
      await transcribe(Buffer.from("RIFF"), "audio/wav", undefined, { baseUrl: url });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WhisperError);
    expect(caught).toMatchObject({ code: "http", status: 503 });

    await closeServer(servers.pop()!);
    await expect(
      transcribe(Buffer.from("RIFF"), "audio/wav", undefined, { baseUrl: url }),
    ).rejects.toMatchObject({ name: "WhisperError", code: "unreachable" });
  });
});
