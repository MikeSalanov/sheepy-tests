import { test } from '@playwright/test';

export const report = {
  description: (text: string) => test.info().annotations.push({ type: 'description', description: text }),
  issue: (text: string) => test.info().annotations.push({ type: 'issue', description: text }),
  assumption: (text: string) => test.info().annotations.push({ type: 'mock-assumption', description: text }),
};

export const knownGap = (description: string) => {
  test.info().annotations.push({ type: 'known-gap', description });
};
