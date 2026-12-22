// Adds the sample vendor's "Pond Life Quiz" to the PAC Readings module through Deep Linking, publishes
// it, and opens the instructor view. Run after instructor.mjs (which creates the module).
import { chromium, login, shot, ADMIN, CANVAS, CONNECTOR, COURSE } from "./common.mjs";
const browser = await chromium.launch();
const { page } = await login(browser, ADMIN);
const ITEM = "Pond Life Quiz";
try {
  await page.goto(`${CANVAS}/courses/${COURSE}/modules`);
  await page.waitForLoadState("networkidle");
  if (!(await page.getByText(ITEM).count())) {
    await page.locator("[aria-label*=\"Add Item to PAC Readings\" i], button[title*=\"Add Item\" i], .add_module_item_link").first().click();
    await page.waitForTimeout(1500);
    await page.locator("select:visible").first().selectOption({ label: "External Tool" });
    await page.waitForTimeout(1000);
    await page.getByText("PAC Course Readings").first().click();
    await page.waitForTimeout(5000);
    const tool = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
    await shot(page, "deep-link-picker-assessment");
    await tool.getByLabel(new RegExp(ITEM)).check();
    await tool.getByRole("button", { name: "Add to course" }).click();
    await page.waitForTimeout(5000);
  }
  await page.reload(); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /Publish All/ }).click();
  await page.waitForTimeout(800);
  await page.getByText(/Publish all modules and items/i).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const confirm = page.getByRole("button", { name: /^(Continue|Publish|Yes)$/ });
  if (await confirm.count()) await confirm.first().click();
  await page.waitForTimeout(5000);
  await page.reload(); await page.waitForLoadState("networkidle");
  await shot(page, "published-assessment");
  await page.getByText(ITEM).first().click();
  await page.waitForTimeout(6000);
  const tool = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
  if (process.env.SYNC === "1" && tool) {
    await tool.getByRole("button", { name: "Sync results now" }).click();
    await page.waitForTimeout(6000);
    const t2 = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
    console.log("sync:", (await t2.locator("main, body").first().innerText()).replace(/\s+/g, " ").slice(0, 400));
    await page.getByText(ITEM).first().click().catch(() => {});
    await page.goto(page.url()); await page.waitForTimeout(6000);
  }
  await shot(page, "instructor-assessment");
  const t3 = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
  console.log("instructor view:", t3 ? (await t3.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 400) : "no tool frame");
} catch (e) { console.log("ERR", e.message.split("\n")[0]); await shot(page, "error"); }
await browser.close();
