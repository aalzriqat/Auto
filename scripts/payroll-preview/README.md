# Payroll preview

Run from the worktree root with dependencies and Playwright Chromium installed.
The shared builder reads the generated Next font CSS and files from an AutoFlow
build. Set DASHBOARD_FONTS to its .next/static/media folder if the build is
outside E:/Auto/Auto. The sibling chunks folder must belong to the same build.

```powershell
node scripts/payroll-preview/run.mjs before
node scripts/payroll-preview/run.mjs after
node scripts/payroll-preview/checks.mjs
```

Each capture run writes 40 images to C:/tmp/payroll-redesign under before or
after. Open site-after/index.html in that folder to explore without a server.
Use ?lang=ar&theme=dark&state=approved for Arabic payment review. Other states
include draft, empty, loading, error and drift. Add &role=reader for payroll
view without management or sale access.

Before loads the payroll page, payroll components and dictionary at 79daefe4a
with the approved shell from the dashboard branch. Both versions share the
same synthetic data. Only the featured December run has sample payslips.
All mutations are intercepted locally and deliberately reject to simulate
a lost response. The browser checks inspect these attempted calls, including
the command identity across retries. No Clerk session or Convex connection
is used. Run checks after rebuilding the after site.
