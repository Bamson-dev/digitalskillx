"use client";
import { Component, type ReactNode } from "react";

/** Hides only this section if it crashes in the browser; rest of page loads. */
export class SectionBoundary extends Component<
  { name: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error(`[section:${this.props.name}]`, error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
