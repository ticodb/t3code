import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";

export function openQuestionLink(
  href: string,
  {
    environmentId,
    threadId,
    workspaceRoot,
    homeDirectory,
    navigate,
    openPullRequest,
  }: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspaceRoot: string | null;
    readonly homeDirectory?: string | undefined;
    readonly navigate: (
      route: "ThreadFile",
      params: {
        environmentId: string;
        threadId: string;
        path: ReturnType<typeof fileRoutePathSegments>;
        line?: string;
      },
    ) => void;
    readonly openPullRequest: (href: string) => Promise<boolean>;
  },
) {
  const link = resolveMarkdownLinkPresentation(href);
  if (link.kind !== "file") {
    void openPullRequest(href);
    return;
  }
  const path = resolveFileLinkPath(workspaceRoot, link.path, homeDirectory);
  if (path === null) return;
  navigate("ThreadFile", {
    environmentId: String(environmentId),
    threadId: String(threadId),
    path: fileRoutePathSegments(resolveWorkspaceRelativeFilePath(workspaceRoot, path) ?? path),
    ...(link.line ? { line: String(link.line) } : {}),
  });
}

export const questionStepClass =
  "h-[44px] w-[44px] items-center justify-center rounded-md active:bg-subtle";
export const questionStepperActionSize = "default";

export function questionStopControl(onPress: (() => void) | undefined, canOperate: boolean) {
  return onPress ? { variant: "danger" as const, onPress, disabled: !canOperate } : null;
}
