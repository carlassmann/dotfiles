import { usageReport } from "./usage.js";

export default {
  id: "dotfiles.subscription-usage",
  setup(context) {
    async function showUsage() {
      context.ui.toast.show({ message: "Checking subscription usage…", duration: 2000 });
      try {
        const report = await usageReport(context.client);
        const dialog = context.ui.dialog.alert({ title: "Subscription usage", message: report });
        context.ui.dialog.set({ size: "xlarge" });
        await dialog;
      } catch (error) {
        context.ui.toast.show({ title: "Usage", message: String(error?.message ?? error), variant: "error" });
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "dotfiles.subscription-usage.show",
          title: "Show subscription usage",
          group: "Usage",
          palette: true,
          // Built-in /usage already shows OpenCode workspace budgets.
          slash: { name: "subs", aliases: ["quota", "limits"] },
          run: showUsage,
        },
      ],
    }));
  },
};
