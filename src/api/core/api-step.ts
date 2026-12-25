import { test } from '@playwright/test';

type AsyncMethod = (...args: never[]) => Promise<unknown>;

export function apiStep(title?: string) {
  return function <T extends AsyncMethod>(target: T, context: ClassMethodDecoratorContext): T {
    const stepTitle = title ?? String(context.name);
    return function (this: unknown, ...args: Parameters<T>) {
      return test.step(stepTitle, () => target.apply(this, args), { box: true });
    } as unknown as T;
  };
}
