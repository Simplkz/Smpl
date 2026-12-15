// Contacts must not leak through free text before the buyer agrees to exchange them.
// The server repeats this check in P0-core; here it only shows the rule in the mock-up.
const email = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const link = /(https?:\/\/|www\.)|\b[a-z0-9-]+\.(kz|қаз|com|ru|net|org|me)\b/i;
const phone = /(?:\+?\d[\s\-().]*){10,}/;
const messenger = /(?:^|\s)@[a-z0-9_]{4,}/i;

export function containsContacts(text: string): boolean {
  return email.test(text) || link.test(text) || phone.test(text) || messenger.test(text);
}
