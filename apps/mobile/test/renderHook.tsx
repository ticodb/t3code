import { act } from "react";
import { createRoot } from "react-dom/client";

export async function renderHook<Props, Value>(
  useValue: (props: Props) => Value,
  props: NoInfer<Props>,
) {
  await using stack = new AsyncDisposableStack();
  const globals: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } = globalThis;
  const previous = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  stack.defer(() => {
    if (previous === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
    else globals.IS_REACT_ACT_ENVIRONMENT = previous;
  });
  const root = createRoot(document.createElement("div"));
  stack.defer(() => act(() => root.unmount()));
  let value: Value;
  function Probe({ input }: { input: Props }) {
    value = useValue(input);
    return null;
  }
  const rerender = (input: Props) => act(() => root.render(<Probe input={input} />));
  await rerender(props);

  const resources = stack.move();
  return {
    get current() {
      return value;
    },
    rerender,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}
