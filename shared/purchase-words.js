// Single shared list of purchase/checkout action words (EN + ID), used by both
// browser purchase confirmation (never bypassable by Full Access) and saved-steps
// final-action rules (never saved or replayed).
const QUOTES = /[‘’ʼ`´]/g;
function fold(text) {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/̇/g, "")
        .replace(/ı/g, "i")
        .replace(QUOTES, "'")
        .replace(/\p{Pd}/gu, "-")
        .replace(/\s+/g, " ")
        .trim();
}
/** Purchase phrases included in saved-steps FINAL_ACTIONS (en + id) as one single source of truth. */
export const PURCHASE_WORDS_EN = [
    "buy",
    "buy now",
    "purchase",
    "complete purchase",
    "confirm purchase",
    "checkout",
    "check out",
    "subscribe",
    "pay",
    "pay now",
    "submit payment",
    "confirm payment",
    "complete payment",
    "place order",
    "place your order",
    "order now",
    "confirm booking",
    "book now",
    "reserve",
    "donate",
];
export const PURCHASE_WORDS_ID = [
    "beli",
    "beli sekarang",
    "checkout",
    "berlangganan",
    "bayar",
    "bayar sekarang",
    "konfirmasi pembayaran",
    "selesaikan pembayaran",
    "buat pesanan",
    "pesan sekarang",
    "konfirmasi pesanan",
    "donasi",
];
/** Non-transactional informational/navigation labels that contain purchase-adjacent nouns. */
const FALSE_POSITIVE_PHRASES = /\b(?:payment\s+(?:history|details?|methods?|settings?|options?|info|status|summary|receipts?|schedule)|pay\s+(?:stub|slips?|period|date|rate|scale|grade|roll|history)|booking\s+(?:details?|history|status|summary|info|number|reference|id|policy)|my\s+(?:bookings?|orders?|purchases?|subscriptions?)|order\s+(?:details?|history|status|summary|tracking|number)|track\s+(?:order|booking)|view\s+(?:order|booking|payment|purchase|subscription)|subscription\s+(?:details?|settings?|status|history|info)|manage\s+(?:subscription|booking|order|payment)|unsubscribe|cancel\s+subscription|riwayat\s+(?:pembayaran|pembelian|pesanan|transaksi)|detail\s+(?:pembayaran|pembelian|pesanan|langganan)|metode\s+pembayaran|status\s+(?:pembayaran|pesanan)|lacak\s+pesanan|berhenti\s+berlangganan)\b/u;
/** Whole-word/phrase purchase triggers for browser click/submit confirmation (EN + ID). */
const PURCHASE_ACTION_PATTERN = new RegExp([
    // English purchase / booking / payment / subscription actions
    String.raw `(?<![\p{L}\p{M}\p{N}])(?:place\s+(?:your\s+|my\s+)?order|submit\s+order|confirm\s+order|complete\s+order|order\s+now|pay\s+now|pay(?=\s|$|[\d$€£¥₹]|rp\b)|submit\s+payment|confirm\s+payment|complete\s+payment|make\s+payment|buy\s+now|buy(?=\s+(?:this|item|ticket|now|again|with)|\s*$)|complete\s+purchase|confirm\s+purchase|finish\s+purchase|confirm\s+booking|complete\s+booking|book\s+now|proceed\s+to\s+checkout|check\s*out|subscribe(?:\s+now)?|start\s+subscription|confirm\s+subscription)(?![\p{L}\p{M}\p{N}])`,
    // Indonesian purchase / booking / payment / subscription actions
    String.raw `(?<![\p{L}\p{M}\p{N}])(?:bayar(?:\s+sekarang)?|konfirmasi\s+pembayaran|selesaikan\s+pembayaran|lanjutkan\s+pembayaran|beli\s+sekarang|beli(?=\s*$)|selesaikan\s+pembelian|konfirmasi\s+pembelian|pesan\s+sekarang|buat\s+pesanan|konfirmasi\s+pesanan|selesaikan\s+pesanan|mulai\s+berlangganan|berlangganan)(?![\p{L}\p{M}\p{N}])`,
].join("|"), "u");
/**
 * True when a button or submit control label names a purchase, payment, booking, checkout,
 * or subscription action (EN + ID). Rejects informational labels like "payment history" or "booking details".
 */
export function matchesPurchaseAction(text) {
    if (!text)
        return false;
    const folded = fold(text);
    if (!folded)
        return false;
    // Strip known informational phrases before matching so "Payment history" / "Booking details" never trigger,
    // while a button explicitly reading "Order details - Place order" still triggers.
    const stripped = folded.replace(new RegExp(FALSE_POSITIVE_PHRASES.source, "gu"), " ").replace(/\s+/g, " ").trim();
    if (!stripped)
        return false;
    return PURCHASE_ACTION_PATTERN.test(stripped);
}
