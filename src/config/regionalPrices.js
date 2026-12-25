// Launch prices for the Gulf, by package catalogKey. A country that is not
// listed here, or a package without a row, uses the package's own EGP price.
//
// Whole numbers in the country's own currency. The visitor sees this price;
// Paymob charges its EGP equivalent, locked when the checkout price is quoted.
//
// Program prices for the same countries live in the website:
// speexify-frontend_/lib/programs.mjs. Change both together.
export const REGIONAL_PRICES = Object.freeze({
  SA: { currency: "SAR", name: "Saudi Arabia", packages: {
    "1on1-4": 239, "1on1-12": 649, "1on1-24": 1190, "1on1-48": 2190,
    "group-4": 149, "group-12": 399, "group-24": 749, "group-48": 1390,
  } },
  AE: { currency: "AED", name: "United Arab Emirates", packages: {
    "1on1-4": 259, "1on1-12": 699, "1on1-24": 1290, "1on1-48": 2390,
    "group-4": 169, "group-12": 449, "group-24": 849, "group-48": 1550,
  } },
  KW: { currency: "KWD", name: "Kuwait", packages: {
    "1on1-4": 20, "1on1-12": 54, "1on1-24": 99, "1on1-48": 185,
    "group-4": 12, "group-12": 33, "group-24": 62, "group-48": 115,
  } },
  QA: { currency: "QAR", name: "Qatar", packages: {
    "1on1-4": 249, "1on1-12": 679, "1on1-24": 1250, "1on1-48": 2350,
    "group-4": 159, "group-12": 429, "group-24": 799, "group-48": 1490,
  } },
  OM: { currency: "OMR", name: "Oman", packages: {
    "1on1-4": 21, "1on1-12": 56, "1on1-24": 103, "1on1-48": 190,
    "group-4": 13, "group-12": 36, "group-24": 66, "group-48": 122,
  } },
  BH: { currency: "BHD", name: "Bahrain", packages: {
    "1on1-4": 21, "1on1-12": 56, "1on1-24": 103, "1on1-48": 190,
    "group-4": 13, "group-12": 36, "group-24": 66, "group-48": 122,
  } },
});

/** The local price of a package, or null when the country pays the EGP price. */
export function regionalPackagePrice(pkg, countryCode) {
  const region = Object.hasOwn(REGIONAL_PRICES, countryCode || "") ? REGIONAL_PRICES[countryCode] : null;
  const amount = region?.packages[pkg?.catalogKey];
  return amount ? { amount, currency: region.currency, regionName: region.name } : null;
}
