// TAP-160: the texts of one language. All three are written side by side in i18n.js; a visitor loads only the one in use.
export const LANGS = ['ru', 'kk', 'en'];

let texts = {};
export const hasText = (key) => Object.hasOwn(texts, key);
export const textOf = (key) => (hasText(key) ? texts[key] : key);
/** Asks for a language; the page changes to it only when the texts are here. */
export async function loadLanguage(lang) {
  const { default: loaded } = await import(`./texts${lang}.js`);
  return () => { texts = loaded; };
}

/** Field names of API errors to label keys. */
export const FIELD_LABELS = {
  cooperation: 'spWork', supplierKind: 'spKind', supplierNote: 'spNote', register: 'spRegister', registerUrl: 'spUrl', result: 'spResult', checkedOn: 'rsCheckedOn',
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
