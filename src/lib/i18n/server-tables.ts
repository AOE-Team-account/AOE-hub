import "server-only";
import en from "./en.json";
import zhCN from "./zh-CN.json";
import zhTW from "./zh-TW.json";
import type { StaticLanguage, Table } from "./strings";

// Compile-time guard: these assignments fail the build if a key is missing.
const enTable: Table = en;
const zhCNTable: Table = zhCN;
const zhTWTable: Table = zhTW;

export const STATIC_TABLES: Record<StaticLanguage, Table> = {
  en: enTable,
  "zh-CN": zhCNTable,
  "zh-TW": zhTWTable,
};
