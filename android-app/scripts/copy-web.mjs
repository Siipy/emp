// Copies the HQ web app (../admin/app) into www/ so it is packed inside the APK.
// The APK never loads the website: only data comes from Supabase.
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = p => fileURLToPath(new URL(p, import.meta.url));
rmSync(here("../www"), { recursive: true, force: true });
mkdirSync(here("../www"));
cpSync(here("../../admin/app"), here("../www"), { recursive: true, filter: src => !src.endsWith("sw.js") && !src.endsWith(".webmanifest") });
console.log("Copied admin/app into www/");
