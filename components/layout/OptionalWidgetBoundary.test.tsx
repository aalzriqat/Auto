// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { OptionalWidgetBoundary } from "./OptionalWidgetBoundary";

const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException: sentry.captureException }));

const mode = vi.hoisted(() => ({ broken: true }));

function Widget() {
  // Convex's useQuery throws during render for a missing public function.
  if (mode.broken) throw new Error("Could not find public function");
  return <button type="button">Assistant</button>;
}

function bar(resetKey: string) {
  return (
    <header>
      <span>Top bar</span>
      <OptionalWidgetBoundary widget="expense-assistant" resetKey={resetKey}>
        <Widget />
      </OptionalWidgetBoundary>
      <span>Sibling</span>
    </header>
  );
}

beforeEach(() => {
  mode.broken = true;
  sentry.captureException.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("a throwing widget renders nothing and its siblings stay", () => {
  render(bar("/a"));
  expect(screen.getByText("Top bar")).toBeTruthy();
  expect(screen.getByText("Sibling")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("the failure is reported with the widget name", () => {
  render(bar("/a"));
  expect(sentry.captureException).toHaveBeenCalledTimes(1);
  const [error, context] = sentry.captureException.mock.calls[0] as [Error, { tags?: { widget?: string } }];
  expect(error.message).toBe("Could not find public function");
  expect(context.tags?.widget).toBe("expense-assistant");
});

test("a changed reset key tries the widget again", () => {
  const view = render(bar("/a"));
  expect(screen.queryByRole("button")).toBeNull();
  mode.broken = false;
  view.rerender(bar("/a"));
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(bar("/b"));
  expect(screen.getByRole("button", { name: "Assistant" })).toBeTruthy();
});

test("a healthy widget is rendered untouched and not reported", () => {
  mode.broken = false;
  render(bar("/a"));
  expect(screen.getByRole("button", { name: "Assistant" })).toBeTruthy();
  expect(sentry.captureException).not.toHaveBeenCalled();
});
