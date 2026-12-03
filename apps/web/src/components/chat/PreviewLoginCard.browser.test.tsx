import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { PreviewLoginApprovalForm } from "./PreviewLoginCard";

it("requires a choice between saved accounts before allowing a sign-in", async () => {
  const onAnswer = vi.fn(async () => true);
  await using screen = await render(
    <PreviewLoginApprovalForm
      login={{
        origin: "https://app.example.test",
        username: null,
        outcome: "pending",
        logins: [
          { id: "alice", username: "alice@example.test", label: "Personal" },
          { id: "bob", username: "bob@example.test", label: "Work" },
        ],
      }}
      onAnswer={onAnswer}
    />,
  );

  const approve = screen.getByRole("button", { name: "Fill and sign in" });
  const remember = screen.getByRole("button", { name: "Allow for this thread" });
  await expect.element(approve).toBeDisabled();
  await expect.element(remember).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Don't fill" })).toBeEnabled();

  await screen.getByRole("radio", { name: "bob@example.test · Work" }).click();
  await remember.click();
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith("thread", "bob");
  await expect.element(approve).toBeDisabled();
});
