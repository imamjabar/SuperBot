import { describe, expect, it, vi } from "vitest";

import { SourceError } from "../connected-reads.ts";
import { findDraftsMailbox, openGuard, saveDraft } from "./client.ts";
import { computeThreadIds, createEmailReadSession, decodeEmailId, encodeEmailId, extractPreview, type ReadImapClient, type ReadImapMessage } from "./reads.ts";
import type { EmailAccount } from "./store.ts";

const account: EmailAccount = {
  address: "Me@Shop.Example",
  username: "me@shop.example",
  password: "secret-password",
  imap: { host: "imap.shop.example", port: 993, secure: true },
  connectedAt: 1_000,
};

interface FakeBox {
  path: string;
  specialUse?: string;
  uidValidity: bigint;
  messages: ReadImapMessage[];
}

function makeFakeImap(boxes: FakeBox[]) {
  let current: FakeBox | null = null;
  const stats = { connects: 0, logouts: 0, closes: 0, searches: [] as Array<Record<string, unknown>> };
  const client: ReadImapClient = {
    get mailbox() {
      return current ? { exists: current.messages.length, uidValidity: current.uidValidity } : false;
    },
    async getMailboxLock(path) {
      const box = boxes.find((candidate) => candidate.path === path);
      if (!box) throw Object.assign(new Error("missing"), { mailboxMissing: true });
      current = box;
      return { release: () => {} };
    },
    async list() {
      return boxes.map((box) => ({ path: box.path, ...(box.specialUse ? { specialUse: box.specialUse } : {}) }));
    },
    async search(query) {
      stats.searches.push(query);
      if (!current) return [];
      const header = query.header as Record<string, string> | undefined;
      if (header) {
        const [[field, needle]] = Object.entries(header);
        const lower = needle!.toLowerCase();
        return current.messages
          .filter((msg) => {
            const raw = msg.headers?.toString("utf8") ?? "";
            if (field === "message-id" && msg.envelope?.messageId?.toLowerCase().includes(lower)) return true;
            if (field === "in-reply-to" && msg.envelope?.inReplyTo?.toLowerCase().includes(lower)) return true;
            return new RegExp(`^${field}:.*${needle!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "im").test(raw);
          })
          .map((msg) => msg.uid);
      }
      // Simulate date-granular IMAP SEARCH SINCE (returns everything on or after the calendar day).
      const since = query.since instanceof Date ? query.since.getTime() : 0;
      const dayFloor = Math.floor(since / 86_400_000) * 86_400_000;
      return current.messages
        .filter((msg) => {
          const at = msg.envelope?.date instanceof Date ? msg.envelope.date.getTime() : 0;
          return at >= dayFloor;
        })
        .map((msg) => msg.uid);
    },
    async *fetch(range) {
      if (!current) return;
      const wanted = Array.isArray(range) ? new Set(range) : null;
      for (const msg of current.messages) {
        if (!wanted || wanted.has(msg.uid)) yield msg;
      }
    },
    async fetchOne(range) {
      if (!current) return false;
      const uid = Number(range);
      return current.messages.find((msg) => msg.uid === uid) ?? false;
    },
    async logout() {
      stats.logouts += 1;
    },
    close() {
      stats.closes += 1;
    },
  };
  const connect = vi.fn(async () => {
    stats.connects += 1;
    return client;
  });
  return { client, connect, stats };
}

const msg = (uid: number, opts: {
  at: number;
  from: string;
  name?: string;
  subject: string;
  body?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
}): ReadImapMessage => {
  const headerLines = [
    ...(opts.messageId ? [`Message-ID: ${opts.messageId}`] : []),
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`] : []),
    ...(opts.references ? [`References: ${opts.references}`] : []),
  ];
  const raw = [...headerLines, "Content-Type: text/plain; charset=utf-8", "", opts.body ?? "Hello there."].join("\r\n");
  return {
    uid,
    envelope: {
      from: [{ address: opts.from, ...(opts.name ? { name: opts.name } : {}) }],
      subject: opts.subject,
      date: new Date(opts.at),
      ...(opts.messageId ? { messageId: opts.messageId } : {}),
      ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo } : {}),
    },
    internalDate: new Date(opts.at),
    headers: Buffer.from(`${headerLines.join("\r\n")}\r\n`),
    source: Buffer.from(raw),
  };
};

describe("built-in Email ReadSession", () => {
  it("round-trips encoded mailbox + UIDVALIDITY + UID ids and rejects malformed ones", () => {
    const id = encodeEmailId("INBOX/Invoices & Tax", 9876543210n, 42);
    expect(decodeEmailId(id)).toEqual({ mailbox: "INBOX/Invoices & Tax", uidValidity: "9876543210", uid: 42 });
    for (const bad of ["", "imap::1:1", "imap:SU5CT1g:abc:1", "imap:SU5CT1g:1:0", "imap:SU5CT1g:1:-5", "not-imap"]) {
      expect(decodeEmailId(bad), bad).toBeNull();
    }
  });

  it("filters SINCE by exact timestamp, returns newest first, reports more, and reuses one connection until closed", async () => {
    const base = Date.parse("2026-11-28T12:00:00Z");
    const fake = makeFakeImap([{
      path: "INBOX",
      uidValidity: 77n,
      messages: [
        msg(1, { at: base - 60_000, from: "old@x.test", subject: "Too old", messageId: "<old@x.test>" }),
        msg(2, { at: base, from: "ada@x.test", name: "Ada", subject: "First", body: "a".repeat(350), messageId: "<m1@x.test>" }),
        msg(3, { at: base + 10_000, from: "bob@x.test", subject: "Second", messageId: "<m2@x.test>" }),
        msg(4, { at: base + 20_000, from: "carol@x.test", subject: "Third", messageId: "<m3@x.test>" }),
      ],
    }]);
    const session = createEmailReadSession({ account: () => account, guard: openGuard, connect: fake.connect });
    expect(await session.address()).toBe("me@shop.example");
    expect(fake.stats.connects).toBe(0);

    const limited = await session.emails(base, 2);
    expect(limited.more).toBe(true);
    expect(limited.emails.map((email) => email.subject)).toEqual(["Third", "Second"]);

    const all = await session.emails(base, 10);
    expect(all.more).toBe(false);
    expect(all.emails.map((email) => email.subject)).toEqual(["Third", "Second", "First"]);
    expect(all.emails[2]!.from).toBe("Ada <ada@x.test>");
    expect(all.emails[2]!.preview.length).toBe(300);

    const one = await session.message(all.emails[0]!.id);
    expect(one).toMatchObject({ id: all.emails[0]!.id, subject: "Third" });
    expect(fake.stats.connects).toBe(1);

    await session.close?.();
    expect(fake.stats.logouts).toBe(1);
  });

  it("groups messages by Message-ID, In-Reply-To, and References across INBOX and Sent, and treats a lone message as its own thread", async () => {
    const base = Date.parse("2026-11-28T10:00:00Z");
    const fake = makeFakeImap([
      {
        path: "INBOX",
        uidValidity: 10n,
        messages: [
          msg(1, { at: base, from: "ada@x.test", subject: "Plan", messageId: "<root@x.test>" }),
          msg(2, { at: base + 2_000, from: "ada@x.test", subject: "Re: Plan", messageId: "<reply2@x.test>", inReplyTo: "<reply1@shop.example>" }),
          msg(3, { at: base + 3_000, from: "solo@x.test", subject: "No message id" }),
        ],
      },
      {
        path: "Sent",
        specialUse: "\\Sent",
        uidValidity: 20n,
        messages: [
          msg(10, { at: base + 1_000, from: "me@shop.example", subject: "Re: Plan", messageId: "<reply1@shop.example>", inReplyTo: "<root@x.test>", references: "<root@x.test>" }),
        ],
      },
    ]);
    const session = createEmailReadSession({ account: () => account, guard: openGuard, connect: fake.connect });
    const listed = await session.emails(base, 10);
    const solo = listed.emails.find((email) => email.subject === "No message id")!;
    expect(solo.threadId).toBe(solo.id);
    expect(await session.thread(solo.threadId)).toEqual([{ id: solo.id, at: base + 3_000, from: "solo@x.test" }]);

    const grouped = await session.thread("<root@x.test>");
    expect(grouped.map((entry) => entry.from)).toEqual(["ada@x.test", "me@shop.example", "ada@x.test"]);
    expect(grouped.map((entry) => entry.at)).toEqual([base, base + 1_000, base + 2_000]);

    const ids = computeThreadIds([
      { id: "a", at: 1, messageId: "<r@x>", references: [] },
      { id: "b", at: 2, messageId: "<m2@x>", inReplyTo: "<r@x>", references: ["<r@x>"] },
      { id: "c", at: 3, messageId: "<m3@x>", inReplyTo: "<m2@x>", references: [] },
      { id: "d", at: 4, references: [] },
    ]);
    expect([ids.get("a"), ids.get("b"), ids.get("c")]).toEqual(["<r@x>", "<r@x>", "<r@x>"]);
    expect(ids.get("d")).toBe("d");
    await session.close?.();
  });

  it("returns null when a message is gone or UIDVALIDITY changed, and throws SourceError for calendar and github", async () => {
    const fake = makeFakeImap([{ path: "INBOX", uidValidity: 99n, messages: [] }]);
    const session = createEmailReadSession({ account: () => account, guard: openGuard, connect: fake.connect });
    expect(await session.message(encodeEmailId("INBOX", 99n, 555))).toBeNull();
    expect(await session.message(encodeEmailId("INBOX", 1n, 1))).toBeNull();
    expect(await session.message(encodeEmailId("DeletedBox", 1n, 1))).toBeNull();
    expect(await session.message("not-an-imap-id")).toBeNull();
    await expect(session.events(0, 1)).rejects.toBeInstanceOf(SourceError);
    await expect(session.events(0, 1)).rejects.toMatchObject({ app: "googlecalendar", signedOut: true });
    await expect(session.commits("a/b", "main")).rejects.toBeInstanceOf(SourceError);
    await expect(session.commits("a/b", "main")).rejects.toMatchObject({ app: "github", signedOut: true });
    await session.close?.();
  });

  it("extracts plain-text preview from multipart and HTML bodies", () => {
    const multipart = [
      'Content-Type: multipart/alternative; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hello   world\r\nfrom text.",
      "--b--",
    ].join("\r\n");
    expect(extractPreview(multipart)).toBe("Hello world from text.");
    expect(extractPreview("Content-Type: text/html\r\n\r\n<p>Hi <b>Ada</b></p>")).toBe("Hi Ada");
  });

  it("saves drafts to the special-use Drafts folder, falling back to a mailbox named Drafts", async () => {
    expect(findDraftsMailbox([{ path: "Drafts" }, { path: "[Gmail]/Drafts", specialUse: "\\Drafts" }])).toBe("[Gmail]/Drafts");
    expect(findDraftsMailbox([{ path: "INBOX" }, { path: "INBOX.Drafts" }])).toBe("INBOX.Drafts");
    expect(findDraftsMailbox([{ path: "INBOX" }])).toBeNull();

    const appended: Array<{ path: string; raw: string; flags: string[] }> = [];
    const saved = await saveDraft(account, openGuard, {
      to: ["ada@x.test"],
      subject: "Re: Plan",
      text: "Sounds good.",
      inReplyTo: "<root@x.test>",
    }, async () => ({
      list: async () => [{ path: "INBOX" }, { path: "Entwuerfe", specialUse: "\\Drafts" }] as never,
      append: async (path: string, content: string | Buffer, flags?: string[]) => {
        appended.push({ path, raw: Buffer.isBuffer(content) ? content.toString("utf8") : content, flags: flags ?? [] });
        return {} as never;
      },
      logout: async () => {},
      close: () => {},
    }));
    expect(saved.mailbox).toBe("Entwuerfe");
    expect(appended).toHaveLength(1);
    expect(appended[0]!.flags).toEqual(["\\Draft", "\\Seen"]);
    expect(appended[0]!.raw).toContain("In-Reply-To: <root@x.test>");
    expect(appended[0]!.raw).toContain("To: ada@x.test");
  });
});
