export function buttonSizeClass(size: "default" | "compact" | undefined) {
  return size === "compact" ? "min-h-10 px-5" : "min-h-[44px] px-6 android:min-h-[48px]";
}

export function controlPillSizeClass(
  variant: "circle" | "pill" | "primary" | "danger",
  label: string | undefined,
) {
  const isCircle =
    variant === "circle" || variant === "danger" || (variant === "primary" && !label);
  return isCircle
    ? "h-[44px] w-[44px] items-center justify-center rounded-full android:h-[48px] android:w-[48px]"
    : variant === "primary"
      ? "h-[44px] flex-row items-center justify-center gap-2 rounded-full px-5 android:h-[48px]"
      : "h-[44px] flex-row items-center justify-center gap-2 rounded-full px-3.5 android:h-[48px]";
}
