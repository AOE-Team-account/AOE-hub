import { getServerT } from "@/lib/i18n/server";

export default async function SupportLoading() {
  const { t } = await getServerT();
  return (
    <div className="page-loading" role="status" aria-live="polite" aria-busy="true">
      <p>{t("common.loading")}</p>
      <div className="page-loading-line" aria-hidden="true" />
      <div className="page-loading-line" aria-hidden="true" />
      <div className="page-loading-line short" aria-hidden="true" />
    </div>
  );
}
