import { describe, expect, it } from "vitest";

import { checkUnbackedClaims, extractClaims, toolKindsFor, type ToolCallEvidence } from "./claim-check.ts";

describe("extractClaims", () => {
  it.each([
    ["I sent the report to the client.", "send"],
    ["I've emailed Alice with the invoice.", "email"],
    ["I messaged Bob on Slack.", "message"],
    ["I posted the update to the channel.", "post"],
    ["I saved the summary to notes.md.", "save"],
    ["I scheduled the meeting for Friday at 10am.", "schedule"],
    ["I created the GitHub issue for this bug.", "create"],
    ["I deleted the old draft.", "delete"],
    ["I booked the flight to Singapore.", "book"],
    ["The email has been sent.", "email"],
    ["The reminder has been scheduled.", "schedule"],
    ["The file is now saved.", "save"],
    ["Email sudah terkirim ke Budi.", "email"],
    ["Pesan sudah dikirim ke grup.", "message"],
    ["Catatan sudah disimpan.", "save"],
    ["Rapat sudah dijadwalkan untuk besok.", "schedule"],
    ["Berkas lama sudah dihapus.", "delete"],
    ["Draft laporan sudah dibuat.", "create"],
    ["Tiket sudah dibooking.", "book"],
    ["Terkirim ke semua peserta.", "send"],
    ["Disimpan ke folder proyek.", "save"],
    ["Dijadwalkan setiap Senin.", "schedule"],
    ["Dihapus dari daftar.", "delete"],
    ["Dibuat di repositori utama.", "create"],
  ])("detects completed action claim: %s -> %s", (reply, expectedKind) => {
    const claims = extractClaims(reply);
    expect(claims.map((claim) => claim.kind)).toContain(expectedKind);
  });

  it.each([
    "I will send the email once you confirm.",
    "I'll save the file after you review it.",
    "If you want, I can save this to memory.",
    "Would you like me to schedule the meeting?",
    "Shall I delete the old draft?",
    "I'm going to create the ticket next.",
    "I have not sent the email yet.",
    "I didn't save the changes because of a conflict.",
    "I couldn't book the flight — the site timed out.",
    "Failed to delete the file due to permissions.",
    "Email akan dikirim setelah Anda setujui.",
    "Kalau mau, saya bisa simpan catatan ini.",
    "Pesan belum dikirim karena alamat belum lengkap.",
    "File tidak dihapus.",
    "Gagal dibuat karena izin ditolak.",
    "Apakah mau dijadwalkan untuk besok?",
    "Here is the draft:\n```\nI sent the email and saved the file.\n```",
    'The email quoted them saying "I deleted the account and booked a hotel."',
    "Use `saved = true` to mark the record.",
    "A webhook is sent whenever an event fires.",
  ])("ignores future, conditional, negated, quoted, code, or non-claim text: %s", (reply) => {
    expect(extractClaims(reply)).toEqual([]);
  });

  it("extracts a real claim while ignoring a conditional second clause", () => {
    const claims = extractClaims("I emailed Alice, and if you want I can also message Bob.");
    expect(claims.map((claim) => claim.kind)).toEqual(["email"]);
    expect(extractClaims("I saved the draft and will email Alice later.").map((claim) => claim.kind)).toEqual(["save"]);
  });
});

describe("toolKindsFor", () => {
  it("never counts failed or read-only tool calls", () => {
    expect([...toolKindsFor({ name: "GMAIL_SEND_EMAIL", ok: false })]).toEqual([]);
    expect([...toolKindsFor({ name: "GMAIL_SEND_EMAIL" })]).toEqual([]);
    expect([...toolKindsFor({ name: "Read", ok: true })]).toEqual([]);
    expect([...toolKindsFor({ name: "GMAIL_FETCH_EMAILS", ok: true })]).toEqual([]);
    expect([...toolKindsFor({ name: "Bash", ok: true, summary: "ls -la" })]).toEqual([]);
    expect([...toolKindsFor({ name: "Bash", ok: true, summary: "git status" })]).toEqual([]);
  });

  it("classifies successful action tools accurately", () => {
    expect(toolKindsFor({ name: "GMAIL_SEND_EMAIL", ok: true }).has("email")).toBe(true);
    expect(toolKindsFor({ name: "mcp__agents__post_to_room", ok: true }).has("message")).toBe(true);
    expect(toolKindsFor({ name: "Write", ok: true }).has("save")).toBe(true);
    expect(toolKindsFor({ name: "memory_update", ok: true, input: '{"action":"append","text":"x"}' }).has("save")).toBe(true);
    expect(toolKindsFor({ name: "memory_update", ok: true, input: '{"action":"forget","oldText":"x"}' }).has("delete")).toBe(true);
    expect(toolKindsFor({ name: "GOOGLECALENDAR_CREATE_EVENT", ok: true }).has("schedule")).toBe(true);
    expect(toolKindsFor({ name: "Bash", ok: true, summary: "rm -f old.txt" }).has("delete")).toBe(true);
    expect(toolKindsFor({
      name: "COMPOSIO_MULTI_EXECUTE_TOOL",
      ok: true,
      input: JSON.stringify({ tools: [{ tool_slug: "GMAIL_SEND_EMAIL" }] }),
    }).has("email")).toBe(true);
  });
});

describe("checkUnbackedClaims", () => {
  it("flags an unbacked claim when only read tools or failed tools ran", () => {
    const tools: ToolCallEvidence[] = [
      { name: "GMAIL_FETCH_EMAILS", ok: true },
      { name: "GMAIL_SEND_EMAIL", ok: false },
    ];
    const result = checkUnbackedClaims({ reply: "I've emailed Alice the report.", tools });
    expect(result).not.toBeNull();
    expect(result!.unbacked.map((claim) => claim.kind)).toEqual(["email"]);
    expect(result!.note).toMatch(/^\[SuperBot:/);
    expect(result!.note).toContain("Do it now with the right tool");
  });

  it("passes when a matching successful tool ran", () => {
    expect(checkUnbackedClaims({
      reply: "Email sudah terkirim ke Budi.",
      tools: [{ name: "GMAIL_SEND_EMAIL", ok: true }],
    })).toBeNull();
    expect(checkUnbackedClaims({
      reply: "I saved the notes and created the summary.",
      tools: [{ name: "Write", ok: true }],
    })).toBeNull();
    expect(checkUnbackedClaims({
      reply: "Berkas lama sudah dihapus.",
      tools: [{ name: "Bash", ok: true, summary: "rm old-draft.md" }],
    })).toBeNull();
  });

  it("flags only the unbacked claim when one action ran and another did not", () => {
    const result = checkUnbackedClaims({
      reply: "I saved the draft and emailed Alice.",
      tools: [{ name: "Write", ok: true }],
    });
    expect(result?.unbacked.map((claim) => claim.kind)).toEqual(["email"]);
  });
});
