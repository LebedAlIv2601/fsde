import { fileURLToPath } from "node:url";
import { experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import { expect, test } from "vitest";

test("Плагин и тесты импортируют только публичный SDK и объявленные пакеты", async () => {
  // When
  const scan = await experimental_scanPublicSdkOnly(fileURLToPath(new URL("..", import.meta.url)), {
    allow: [
      /^@get-bb\/plugin-sdk\/testing(\/app)?$/,
      /^yaml$/,
      /^react$/,
      /^vitest(\/config)?$/,
      /^@testing-library\/react$/,
    ],
  });

  // Then
  expect(scan.violations).toEqual([]);
  expect(scan.privateDependencies).toEqual([]);
});
