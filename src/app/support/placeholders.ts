// Greppable blanks for the support pages. Do NOT fill these with invented
// names, URLs, or wallet addresses — they are filled by the site owners.
// Job 2 (Task N) uses PAYPAL_ME_URL and SHOW_TRON_ROW; Job 1 only needs LOGO_SRC.

// Current logo file is public/aoe-logo.png (copy of taskMNO-aoe-logo.png,
// 501x404). Swap in a bigger logo file later and keep this token greppable.
export const LOGO_SRC = "/aoe-logo.png"; // [PLACEHOLDER: bigger logo file]

// PayPal button href ONLY (Job 2). Real PayPal.Me link given by Carita on Dec 17, 2026.
export const PAYPAL_ME_URL = "https://www.paypal.com/paypalme/AOEivan";

// USDT-on-Tron (TRC-20) row switch (Job 2). Set false to hide the Tron row.
// Hidden: Carita's gifts use one Solana address for USDC and USDT; no Tron.
export const SHOW_TRON_ROW = false; // set false to hide the Tron row

// Hot wallet on Solana (USDC and USDT share this same address).
// Address is copied from Carita's given-details note — never retyped by hand.
export const WALLET_NETWORK = "Solana";
export const WALLET_HOLDER = "Carita"; // one of AOE Team, Canada
export const WALLET_ADDRESS = "4BEjQhSeP8dh55DrgxopnXjbsHai7G21BXnbiERsp2rn";
