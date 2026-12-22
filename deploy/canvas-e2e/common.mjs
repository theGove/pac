import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
export const pw = (f) => readFileSync(f, "utf8").match(/password[^:\n]*:\s*(\S+)/i)[1];
const need = (k) => { if (!process.env[k]) throw new Error(`set ${k}`); return process.env[k]; };
export const CANVAS = need("CANVAS_URL");
export const CONNECTOR = need("CONNECTOR_URL");
export const COURSE = process.env.COURSE_ID ?? "1";
export const ADMIN = { login: need("INSTRUCTOR_LOGIN"), password: pw("/secrets/canvas-admin.txt") };
export const STUDENT = { login: need("STUDENT_LOGIN"), password: pw("/secrets/students.txt") };
mkdirSync("/work/shots", { recursive: true });
let n = 0;
export const shot = async (page, name) => page.screenshot({ path: `/work/shots/${String(++n).padStart(2, "0")}-${name}.png` });
export async function login(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${CANVAS}/login/canvas`);
  await page.fill("#pseudonym_session_unique_id", who.login);
  await page.fill("#pseudonym_session_password", who.password);
  await page.press("#pseudonym_session_password", "Enter");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
  return { ctx, page };
}
export { chromium };
