// Pure (client- and server-safe) rules for PIN sign-in: names, birthday, PINs,
// the name key used to look an account up, and every user-facing message.
// Zod issues carry a CODE as their message; pinMessage() turns a code into
// plain EN/AR text so the same rules produce the same wording everywhere.

import { z } from "zod";
import { isRealIsoDate, MIN_DOB, todayIso } from "@/lib/validation/members";

export type Lang = "ar" | "en";

export const PIN_MESSAGES = {
  name_invalid: [
    "Use 1 to 60 letters for each name (spaces, hyphens and apostrophes are fine).",
    "استخدم من ١ إلى ٦٠ حرفًا لكل اسم (المسافات والشرطة والفاصلة العليا مسموحة).",
  ],
  dob_invalid: ["Enter a valid date of birth.", "أدخل تاريخ ميلاد صحيحًا."],
  dob_future: ["Date of birth can't be in the future.", "لا يمكن أن يكون تاريخ الميلاد في المستقبل."],
  pin_format: ["Your PIN is exactly 4 digits.", "رمزك السري مكوّن من ٤ أرقام بالضبط."],
  pin_trivial: [
    "That PIN is too easy to guess (like 1234, 1111, a year or a date). Pick another.",
    "هذا الرمز سهل التخمين (مثل 1234 أو 1111 أو سنة أو تاريخ). اختر رمزًا آخر.",
  ],
  pin_birth_year: [
    "You can't use your year of birth as your PIN. Pick another.",
    "لا يمكنك استخدام سنة ميلادك رمزًا سريًا. اختر رمزًا آخر.",
  ],
  birth_year_invalid: ["Enter the year you were born (4 digits).", "أدخل سنة ميلادك (٤ أرقام)."],
  pin_mismatch: ["The two PINs don't match.", "الرمزان غير متطابقين."],
  family_pin_format: ["The family PIN is 6 digits.", "رمز العائلة مكوّن من ٦ أرقام."],
  family_pin_wrong: [
    "That family PIN isn't right. Ask in the family group.",
    "رمز العائلة غير صحيح. اسأل في مجموعة العائلة.",
  ],
  duplicate: [
    "Someone with this name and birthday already has an account. Try signing in, or ask an admin.",
    "يوجد حساب بهذا الاسم وتاريخ الميلاد بالفعل. جرّب تسجيل الدخول أو اسأل المشرف.",
  ],
  generic_signin: [
    "Those details don't match. Check your name, birthday and PIN.",
    "البيانات غير متطابقة. تحقق من اسمك وتاريخ ميلادك ورمزك السري.",
  ],
  locked: [
    "Too many tries — wait 15 minutes or ask an admin to reset your PIN",
    "محاولات كثيرة — انتظر ١٥ دقيقة أو اطلب من المشرف إعادة تعيين رمزك السري",
  ],
  locked_day: [
    "Too many tries today — ask a family admin to reset your PIN, or try again tomorrow",
    "محاولات كثيرة اليوم — اطلب من مشرف العائلة إعادة تعيين رمزك السري، أو حاول غدًا",
  ],
  busy: ["Please try again shortly.", "يرجى المحاولة مرة أخرى بعد قليل."],
  too_many_ip: [
    "Too many attempts from this connection. Please try again later.",
    "محاولات كثيرة من هذا الاتصال. حاول لاحقًا.",
  ],
  failed: ["Something went wrong. Please try again.", "حدث خطأ ما. حاول مرة أخرى."],
  not_signed_in: ["Please sign in first.", "يرجى تسجيل الدخول أولًا."],
  old_pin_wrong: ["Your current PIN isn't right.", "رمزك الحالي غير صحيح."],
  same_pin: ["Choose a different PIN from your current one.", "اختر رمزًا مختلفًا عن رمزك الحالي."],
  stale_session: [
    "For your safety, sign out and sign in again with an email link, then try again.",
    "لأمانك، سجّل الخروج ثم ادخل مجددًا عبر رابط البريد الإلكتروني، ثم حاول مرة أخرى.",
  ],
  link_required: [
    "To set a new PIN without the old one, sign in with an email link first (\"Admins: sign in with email\"), then try again within 15 minutes.",
    "لتعيين رمز جديد دون القديم، ادخل أولًا عبر رابط البريد الإلكتروني («للمشرفين: الدخول بالبريد»)، ثم حاول خلال ١٥ دقيقة.",
  ],
  need_birthday: [
    "We need your birthday too, as more than one person has this name.",
    "نحتاج تاريخ ميلادك أيضًا، لأن أكثر من شخص يحمل هذا الاسم.",
  ],
  need_last_name: [
    "We need your last name too, as more than one person has this name and birthday.",
    "نحتاج اسم عائلتك أيضًا، لأن أكثر من شخص يحمل هذا الاسم وتاريخ الميلاد.",
  ],
  device_unknown: [
    "Please sign in with your name, birthday and PIN.",
    "يرجى تسجيل الدخول باسمك وتاريخ ميلادك ورمزك السري.",
  ],
  not_allowed: ["This account can't do that.", "لا يمكن لهذا الحساب تنفيذ ذلك."],
  admin_email_only: [
    "Admins sign in with email, not a PIN. Use \"Admins: sign in with email\" below.",
    "يدخل المشرفون بالبريد الإلكتروني لا بالرمز السري. استخدم «للمشرفين: سجّل الدخول بالبريد» في الأسفل.",
  ],
  join_need_birthday: [
    "Someone with this first name has already joined. Add your birthday so we can tell you apart.",
    "انضم شخص بهذا الاسم من قبل. أضف تاريخ ميلادك لنميّز بينكما.",
  ],
  join_expired: [
    "That took a while, so please type the family PIN again.",
    "استغرق ذلك بعض الوقت، يرجى إدخال رمز العائلة مرة أخرى.",
  ],
} as const satisfies Record<string, readonly [string, string]>;

export type PinMessageCode = keyof typeof PIN_MESSAGES;

export function pinMessage(code: string, lang: Lang): string {
  const entry = (PIN_MESSAGES as Record<string, readonly [string, string]>)[code] ?? PIN_MESSAGES.failed;
  return lang === "ar" ? entry[1] : entry[0];
}

/** The code of the first problem in a zod error (falls back to "failed"). */
export function firstIssueCode(error: z.ZodError): PinMessageCode {
  const code = error.issues[0]?.message;
  return code && code in PIN_MESSAGES ? (code as PinMessageCode) : "failed";
}

// ── digits ──────────────────────────────────────────────────────────────────

/** Arabic-Indic and Persian digits → 0-9, then drop spaces. People type PINs on Arabic keyboards. */
export function normaliseDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, "");
}

// ── trivial PINs ────────────────────────────────────────────────────────────

const COMMON_PINS: ReadonlySet<string> = new Set(["2580", "0852", "1357", "2468", "1379", "1004", "2000", "1122", "6969", "1010"]);

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isDayMonth = (day: number, month: number) => month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1];

/**
 * A year (1900-2039) or a calendar date (MMDD or DDMM). Birthdays are the first
 * thing anyone guesses, and every approved member can read relatives' birthdays
 * in the tree, so no date-shaped PIN is allowed.
 */
export function isDateLikePin(pin: string): boolean {
  if (!/^\d{4}$/.test(pin)) return false;
  const n = Number(pin);
  if (n >= 1900 && n <= 2039) return true;
  const a = Number(pin.slice(0, 2));
  const b = Number(pin.slice(2));
  return isDayMonth(b, a) || isDayMonth(a, b);
}

/** 0000/1111, 1234/4321/3456, 1212/2121, 1122/9900, years, dates and a few famous ones. */
export function isTrivialPin(pin: string): boolean {
  if (!/^\d{4}$/.test(pin)) return false;
  if (isDateLikePin(pin)) return true;
  const d = pin.split("").map(Number);
  if (d.every((x) => x === d[0])) return true;
  const steps = [d[1] - d[0], d[2] - d[1], d[3] - d[2]];
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return true;
  if (d[0] === d[2] && d[1] === d[3]) return true; // abab
  if (d[0] === d[1] && d[2] === d[3]) return true; // aabb
  return COMMON_PINS.has(pin);
}

// ── name key ────────────────────────────────────────────────────────────────

/**
 * Lower-case, Arabic-aware name normalisation. Mirrors public._claim_norm():
 * alef/ya/ta-marbuta variants folded, diacritics and tatweel dropped,
 * punctuation (hyphens, apostrophes) turned into spaces, whitespace collapsed.
 */
export function normaliseName(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u0623\u0625\u0622\u0671]/g, "\u0627") // alef variants -> alef
    .replace(/\u0649/g, "\u064A") // alef maksura -> ya
    .replace(/\u0629/g, "\u0647") // ta marbuta -> ha
    .replace(/[\u064B-\u0670\u065F\u0640]/g, "") // diacritics and tatweel
    .replace(/[^\p{L}\p{N}_\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The lookup key stored in profiles.name_key. */
export function makeNameKey(firstName: string, lastName: string): string {
  return normaliseName(`${firstName} ${lastName}`);
}

// ── schemas ─────────────────────────────────────────────────────────────────

const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}'’ -]*$/u;

export const pinNameSchema = z
  .string()
  .transform((v) => v.normalize("NFKC").replace(/\s+/g, " ").trim())
  .refine((v) => v.length >= 1 && v.length <= 60 && NAME_RE.test(v) && makeNameKey(v, "x").length > 1, "name_invalid");

export const pinDobSchema = z
  .string()
  .trim()
  .refine((v) => isRealIsoDate(v) && v >= MIN_DOB, "dob_invalid")
  .refine((v) => v <= todayIso(), "dob_future");

const digitsPreprocess = (v: unknown) => (typeof v === "string" ? normaliseDigits(v) : v);

/** A new PIN: 4 digits, not trivial. */
export const newPinSchema = z.preprocess(
  digitsPreprocess,
  z
    .string()
    .regex(/^\d{4}$/, "pin_format")
    .refine((v) => !isTrivialPin(v), "pin_trivial"),
);

/** An existing PIN being typed to sign in: format only (never reveal the trivial-PIN rule at sign-in). */
export const pinSchema = z.preprocess(digitsPreprocess, z.string().regex(/^\d{4}$/, "pin_format"));

/** The year someone was born, asked at sign-up only so their PIN can't be it (not stored). */
export const birthYearSchema = z.preprocess(
  digitsPreprocess,
  z
    .string()
    .regex(/^\d{4}$/, "birth_year_invalid")
    .refine((v) => Number(v) >= 1900 && Number(v) <= new Date().getFullYear(), "birth_year_invalid"),
);

/**
 * Why a new (4-digit) PIN is refused, or null. Their own birth year gets its own
 * message, since that is the first PIN anyone would guess for them.
 */
export function newPinIssue(pin: string, birthYear?: string | null): "pin_birth_year" | "pin_trivial" | null {
  if (birthYear && pin === birthYear) return "pin_birth_year";
  return isTrivialPin(pin) ? "pin_trivial" : null;
}

export const familyPinSchema = z.preprocess(digitsPreprocess, z.string().regex(/^\d{6}$/, "family_pin_format"));

/** An optional field: missing, null or "" all mean "not given". */
const optionalField = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? undefined : v), schema.optional());

/**
 * Sign-in on a new device: first name + PIN. The last name and birthday are
 * optional; the server asks for them (need_birthday / need_last_name) only when
 * more than one person has the first name. Giving both is the original full form.
 */
export const pinSignInSchema = z.object({
  firstName: pinNameSchema,
  lastName: optionalField(pinNameSchema),
  dateOfBirth: optionalField(pinDobSchema),
  pin: pinSchema,
});
export type PinSignInInput = z.input<typeof pinSignInSchema>;

/**
 * Join, after the family PIN step: first name, year of birth and your own PIN
 * twice. The full birthday is optional here; the server asks for it
 * (join_need_birthday) when another PIN account already has this first name.
 * The year is only used to refuse it as the PIN. `ticket` is the short-lived
 * proof that the family PIN was right (src/lib/auth/join-ticket.ts).
 */
export const pinJoinSchema = z
  .object({
    ticket: z.string().min(1).max(200),
    firstName: pinNameSchema,
    dateOfBirth: optionalField(pinDobSchema),
    birthYear: birthYearSchema,
    pin: pinSchema,
    pinConfirm: z.preprocess(digitsPreprocess, z.string()),
  })
  .superRefine((v, ctx) => {
    const issue = newPinIssue(v.pin, v.birthYear);
    if (issue) ctx.addIssue({ code: "custom", path: ["pin"], message: issue });
    else if (v.pin !== v.pinConfirm) ctx.addIssue({ code: "custom", path: ["pinConfirm"], message: "pin_mismatch" });
  });
export type PinJoinInput = z.input<typeof pinJoinSchema>;

export const changePinSchema = z
  .object({
    oldPin: pinSchema,
    newPin: newPinSchema,
    newPinConfirm: z.preprocess(digitsPreprocess, z.string()),
  })
  .refine((v) => v.newPin === v.newPinConfirm, { path: ["newPinConfirm"], message: "pin_mismatch" })
  .refine((v) => v.newPin !== v.oldPin, { path: ["newPin"], message: "same_pin" });
export type ChangePinInput = z.input<typeof changePinSchema>;

// ── duplicate-account rule ──────────────────────────────────────────────────

/** Name of the unique index behind "one PIN account per name + birthday". */
export const PIN_IDENTITY_INDEX = "profiles_pin_identity_uidx";
/** At most one PIN account per name without a birthday. */
export const PIN_IDENTITY_NO_BIRTHDAY_INDEX = "profiles_pin_identity_nobirthday_uidx";

/** Did Postgres refuse an insert because that name + birthday already has a PIN account? */
export function isDuplicateIdentityError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const msg = error.message ?? "";
  return (
    msg.includes(PIN_IDENTITY_INDEX) ||
    msg.includes(PIN_IDENTITY_NO_BIRTHDAY_INDEX) ||
    // GoTrue wraps trigger failures as "Database error creating new user".
    (error.code === "23505" && /profiles/.test(msg))
  );
}
