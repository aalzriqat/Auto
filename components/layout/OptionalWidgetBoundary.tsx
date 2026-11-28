"use client";

import { Component, type ReactNode } from "react";

interface OptionalWidgetBoundaryProps {
  widget: string;
  resetKey?: string | null;
  fallback?: ReactNode;
  children: ReactNode;
}

/** RED-stage stub: passes children through, fences nothing. */
export class OptionalWidgetBoundary extends Component<OptionalWidgetBoundaryProps> {
  render() {
    return this.props.children;
  }
}
