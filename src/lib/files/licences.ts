// The four licences a member can choose for an uploaded file (Dec 17, 2026). Default: CC BY-NC 4.0.
export const LICENCES = ["cc-by-nc-4.0", "cc-by-4.0", "cc0-1.0", "all-rights-reserved"] as const;
export type Licence = (typeof LICENCES)[number];
export const DEFAULT_LICENCE: Licence = "cc-by-nc-4.0";

export function cleanLicence(v: unknown): Licence | null {
  return typeof v === "string" && (LICENCES as readonly string[]).includes(v) ? (v as Licence) : null;
}

export const LICENCE_KEY = {
  "cc-by-nc-4.0": "upload.licence.ccByNc",
  "cc-by-4.0": "upload.licence.ccBy",
  "cc0-1.0": "upload.licence.cc0",
  "all-rights-reserved": "upload.licence.allRights",
} as const satisfies Record<Licence, string>;

export const LICENCE_HELP_KEY = {
  "cc-by-nc-4.0": "upload.licence.ccByNc.help",
  "cc-by-4.0": "upload.licence.ccBy.help",
  "cc0-1.0": "upload.licence.cc0.help",
  "all-rights-reserved": "upload.licence.allRights.help",
} as const satisfies Record<Licence, string>;

export const LICENCE_URL: Record<Licence, string | null> = {
  "cc-by-nc-4.0": "https://creativecommons.org/licenses/by-nc/4.0/",
  "cc-by-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "cc0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "all-rights-reserved": null,
};
