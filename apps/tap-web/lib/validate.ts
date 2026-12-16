// Contacts must not leak through free text before the buyer agrees to exchange them.
// The server repeats this check in P0-core; here it only shows the rule in the mock-up.
const email = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const link = /(https?:\/\/|www\.)|\b[a-z0-9-]+\.(kz|қаз|com|ru|net|org|me)\b/i;
const phone = /(?:\+?\d[\s\-().]*){10,}/;
const messenger = /(?:^|\s)@[a-z0-9_]{4,}/i;
// Messengers and social networks named in words ("пишите в вотсап"), and addresses spelled out to slip past the e-mail check.
const messengerName = /(?:whats\s?app|вотс\s?ап|ватс\s?ап|вацап|ватсап|telegram|телеграм|телега|viber|вайбер|instagram|инстаграм|инста\b|t\.me\/|wa\.me\/)/i;
const spelledEmail = /\S+\s*(?:\(|\[)?\s*(?:собака|dog|at)\s*(?:\)|\])?\s*\S+\s*(?:\(|\[)?\s*(?:точка|dot)\s*(?:\)|\])?\s*(?:kz|ru|com|net|org)\b/i;
// Digits split by letters or words ("8 seven 0 one…") are not caught here: moderation handles them in P0.

export function containsContacts(text: string): boolean {
  return email.test(text) || link.test(text) || phone.test(text) || messenger.test(text)
    || messengerName.test(text) || spelledEmail.test(text);
}

// Photos of a product: only common picture formats and a sensible size. The server repeats these checks,
// re-encodes the picture and drops its metadata (location, device) before anyone else sees it.
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

export function checkPhoto(type: string, size: number): 'errPhotoType' | 'errPhotoSize' | null {
  if (!PHOTO_TYPES.includes(type)) return 'errPhotoType';
  if (size > PHOTO_MAX_BYTES) return 'errPhotoSize';
  return null;
}