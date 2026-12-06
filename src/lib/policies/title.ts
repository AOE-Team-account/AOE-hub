// The browser-tab title of a policy page: the document title, plus " — AOEhub" only when the
// title does not already name the site ("AOEhub Terms of Use", "About AOEhub", "AOEhub 使用条款").
export function policyTabTitle(docTitle: string): string {
  return /aoehub/i.test(docTitle) ? docTitle : `${docTitle} — AOEhub`;
}
