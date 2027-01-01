import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";
import { allFontVariables } from "@/lib/fonts";
import { AuthProvider } from "@/contexts/AuthContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { ClimateProvider } from "@/contexts/ClimateContext";
import { LanguageProvider } from "@/contexts/LanguageContext";
import { ReportProvider } from "@/contexts/ReportContext";
import { AppShell } from "@/components/layout/AppShell";
import { getRequestLanguage } from "@/lib/i18n/server";
import { isStaticLanguage, textDirection } from "@/lib/i18n/strings";
import { STATIC_TABLES } from "@/lib/i18n/server-tables";
import { getUiStrings, listReadyLanguages } from "@/lib/translate/ui-languages";
import { isPrivateSite, siteUrl } from "@/lib/site-private";

// SITE_URL and SITE_PRIVATE are read at request time (see connection()) so
// metadataBase, canonical resolution, and the noindex robots meta can switch
// hosts without a rebuild. X-Robots-Tag is also set in src/proxy.ts.
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const title = "AOEhub — Alpha Omega Education";
  const description =
    "A free education hub for homeschool, unschool, and school families: real experience, shared philosophy, and free curriculum.";
  const base = siteUrl();
  const privateSite = isPrivateSite();
  return {
    title,
    description,
    // The address that the share picture's link is built from.
    ...(base ? { metadataBase: new URL(base) } : {}),
    // What shows when a link to the hub is shared (the picture itself is src/app/opengraph-image.png).
    openGraph: { title, description, siteName: "AOEhub", type: "website" },
    twitter: { card: "summary_large_image", title, description },
    ...(privateSite ? { robots: { index: false, follow: false, nocache: true } } : {}),
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The visitor's language is decided on the server (saved choice, else their
  // browser's), so the first page they see is already in it.
  const { lang } = await getRequestLanguage();
  const [initialStrings, readyLanguages] = await Promise.all([
    lang === "en" ? Promise.resolve(null) : isStaticLanguage(lang) ? Promise.resolve(STATIC_TABLES[lang]) : getUiStrings(lang).catch(() => null),
    listReadyLanguages().catch(() => []),
  ]);
  const initialLanguages = readyLanguages.map((l) => ({ ...l, source: "ai" as const }));
  return (
    <html lang={lang} dir={textDirection(lang)} className={allFontVariables}>
      <body>
        <ThemeProvider>
          <ClimateProvider>
          <LanguageProvider initialLang={lang} initialStrings={initialStrings} initialLanguages={initialLanguages}>
            <AuthProvider>
              <ReportProvider>
                <AppShell>{children}</AppShell>
              </ReportProvider>
            </AuthProvider>
          </LanguageProvider>
          </ClimateProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
