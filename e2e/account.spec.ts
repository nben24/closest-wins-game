import { expect, test } from "@playwright/test";
import { onboard } from "./helpers";

test("a guest can read the policies and delete their account", async ({ page }) => {
  await onboard(page);
  await page.evaluate(() => localStorage.setItem("cw-ack-old", "5"));
  await page.goto("/profile");
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { name: "Privacy policy" })).toBeVisible();
  await page.goto("/support");
  await expect(page.getByRole("heading", { name: "Contact us" })).toBeVisible();
  await page.getByRole("link", { name: "your player" }).click();

  const remove = page.getByRole("button", { name: "Delete my account" });
  page.once("dialog", (d) => d.dismiss());
  await remove.click();
  await expect(remove).toBeEnabled();
  expect((await (await page.request.get("/api/me")).json()).player).not.toBeNull();

  page.once("dialog", (d) => d.accept());
  await remove.click();
  await expect(page.getByRole("button", { name: "Let's play" })).toBeVisible();
  expect(await (await page.request.get("/api/me")).json()).toMatchObject({ hasIdentity: false, player: null });
  expect(await page.evaluate(() => localStorage.getItem("cw-ack-old"))).toBeNull();
  await page.reload();
  await onboard(page); // the next player starts clean
});
