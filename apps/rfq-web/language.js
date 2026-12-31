// TAP-160: the texts of one language. All three are written side by side in i18n.js; a visitor loads only the one in use.
export const LANGS = ['ru', 'kk', 'en'];

// TAP-186: the texts of the pages that come later are in a second file, more<language>.js; it comes with the first such page.
let texts = {}, now = null, full = null;
export const hasText = (key) => Object.hasOwn(texts, key);
export function textOf(key) {
  if (hasText(key)) return texts[key];
  if (full !== now) console.error(new Error(`The first texts lack "${key}"`)); // it belongs to the first file: see rfq-web.ts
  return key;
}
/** Asks for a language; the page changes to it only when the texts are here. */
export async function loadLanguage(lang) {
  const files = [import(`./texts${lang}.js`), full ? import(`./more${lang}.js`) : null], [first, more] = await Promise.all(files);
  return () => { texts = { ...first.default, ...more?.default }; now = lang; full = more ? lang : null; };
}
async function moreTexts() {
  while (now === null) await new Promise((done) => setTimeout(done, 10)); // the first file is on its way
  while (full !== now) {
    const lang = now, { default: more } = await import(`./more${lang}.js`);
    if (lang === now && full !== lang) { texts = { ...texts, ...more }; full = lang; }
  }
}
/** A file of a later page together with the texts it needs. */
export const withTexts = async (load) => (await Promise.all([load(), moreTexts()]))[0];

/** Field names of API errors to label keys. */
export const FIELD_LABELS = {
  supplierNeeds: 'bwNeeds', criteria: 'bwCriteria', responsible: 'bwResponsible', cooperation: 'spWork', supplierKind: 'spKind', supplierNote: 'spNote', register: 'spRegister', registerUrl: 'spUrl', result: 'spResult', checkedOn: 'rsCheckedOn',
  warrantyMonths: 'tmWarranty', kit: 'tmKit', returnDays: 'tmReturn', documents: 'tmDocuments', prepayPercent: 'tmPercent', paymentDays: 'tmDays', note: 'ivNote', visibility: 'ivWho', purpose: 'ivPurpose',
  email: 'email', password: 'password', legalName: 'legalName', businessType: 'businessType', commercialName: 'commercialName',
  cityCode: 'city', authority: 'svAuthorityLabel', rules: 'svRulesLabel', isBuyer: 'roles', isSupplier: 'roles', personName: 'personName', phone: 'phone', categories: 'categories',
  serviceArea: 'serviceArea', delivery: 'delivery', description: 'description', title: 'title', categoryCode: 'category',
  neededBy: 'neededBy', offersDueAt: 'offersDueAt', deliveryMode: 'deliveryMode', paymentTerms: 'paymentTerms', items: 'secItems',
  vatRequired: 'vatRequired', partialAllowed: 'partialAllowed', deliveryCostMinor: 'deliveryCostTenge', leadDays: 'leadDays',
  vatIncluded: 'vatIncluded', validUntil: 'validUntil', comment: 'comment', consent: 'consent', contact: 'contactTitle',
  reason: 'rejectReason', token: 'errLink', qty: 'qty', lineNo: 'allocLineLabel', offerId: 'allocSupplier', cancelReason: 'allocCancelReason', details: 'reportDetails', decisionReason: 'decisionReason', accessReason: 'offerAccessReason', blockReason: 'blockReason', decision: 'reportDecision', category: 'reportCategory', transferToken: 'transferCode', allocConsent: 'allocConsent', transferConsent: 'transferConsent', connectCode: 'factorConnectCode', verifyReason: 'verifyRejectReason', factorCode: 'factorCode',
  fullName: 'lgFullName', workEmail: 'lgWorkEmail', code: 'lgCode', contactConsent: 'lgDisclosureName', offerConsent: 'lgDisclosureName', preliminary: 'lgPreliminaryName',
  allow: 'lgDisclosureName', contactMember: 'lgContactMember', contactEmail: 'lgContactEmail', kind: 'lgKind', message: 'lgMessage', replyTo: 'lgReplyTo', answer: 'lgAnswer',
  legalBasis: 'lgBasis', remark: 'dcRemark', question: 'lgQuestion', reply: 'lgReplyText', talksLine: 'lgTalksLines', betterLine: 'saAskLines', talksConsent: 'lgDisclosureName', lines: 'lgTalksLines',
  rating: 'reviewRating', body: 'reviewBody', pastedPrices: 'rsPasteTitle', context: 'rsContext', unit: 'unit',
  company: 'gaCompany', person: 'personName', vat: 'vatIncluded', files: 'gaFiles', whyNot: 'gaWhy', refusalNote: 'comment',
  acceptRules: 'acceptRulesName', acceptPrivacy: 'acceptPrivacyName', acceptSignup: 'acceptSignupName', accept: 'consentAccept',
  inviteEmail: 'email', inviteRole: 'teamRole', bin: 'bin', authorityBasis: 'authorityBasis', appealText: 'appealText',
};
