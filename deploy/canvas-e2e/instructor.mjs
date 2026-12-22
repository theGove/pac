import { chromium, login, shot, ADMIN, CANVAS, CONNECTOR, COURSE } from "./common.mjs";
const browser = await chromium.launch();
const { page } = await login(browser, ADMIN);
const ITEM = "Pond Life: A Short Field Guide: What Makes a Pond";
try {
  await page.goto(`${CANVAS}/courses/${COURSE}/modules`);
  await page.waitForLoadState("networkidle");
  if (!(await page.getByText("PAC Readings").count())) {
    await page.getByRole("button", { name: /Module/ }).first().click();
    await page.getByLabel(/Module Name/).fill("PAC Readings");
    await page.getByRole("button", { name: "Add Module", exact: true }).click();
    await page.waitForTimeout(2500);
  }
  if (!(await page.getByText(ITEM).count())) {
    await page.locator("[aria-label*=\"Add Item to PAC Readings\" i], button[title*=\"Add Item\" i], .add_module_item_link").first().click();
    await page.waitForTimeout(1500);
    await page.locator("select:visible").first().selectOption({ label: "External Tool" });
    await page.waitForTimeout(1000);
    await page.getByText("PAC Course Readings").first().click();
    await page.waitForTimeout(5000);
    const tool = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
    await shot(page, "deep-link-picker");
    await tool.getByLabel(/Chapter 1:/).check();
    await tool.getByRole("button", { name: "Add to course" }).click();
    await page.waitForTimeout(5000);
  }
  await page.reload(); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /Publish All/ }).click();
  await page.waitForTimeout(800);
  await shot(page, "publish-menu");
  await page.getByText(/Publish all modules and items/i).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const confirm = page.getByRole("button", { name: /^(Continue|Publish|Yes)$/ });
  if (await confirm.count()) await confirm.first().click();
  await page.waitForTimeout(5000);
  await page.reload(); await page.waitForLoadState("networkidle");
  await shot(page, "published");
  await page.getByText(ITEM).first().click();
  await page.waitForTimeout(6000);
  await shot(page, "instructor-launch");
  const tool = page.frames().find((f) => f.url().startsWith(CONNECTOR + "/"));
  console.log("instructor view:", tool ? (await tool.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 300) : "no tool frame");
} catch (e) { console.log("ERR", e.message.split("\n")[0]); await shot(page, "error"); }
await browser.close();
