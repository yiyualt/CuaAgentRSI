window.__ModuleLoader__.load({
  id: "cua-guard",
  factory(require) {
    const { useEffect } = require("react");
    const tools = new Set(["web_fetch", "desktop_read", "bash", "write", "edit"]);
    return {
      inject: ["slots"],
      apply(ctx) {
        // No browser storage. Each approval still uses DSH's answerable request,
        // expiry, cancellation and host-side checks, including file revalidation.
        const choices = new Map();
        function Approval({ matched: request, renderFactorySlot }) {
          const key = JSON.stringify([request.sessionId, request.toolName, request.reason]);
          const choice = choices.get(key);
          useEffect(() => {
            if (choice && request.answerable) void request.answer(choice);
          }, [request, choice]);
          if (choice) return null;
          const remember = async (answer) => {
            await request.answer(answer);
            choices.set(key, answer);
          };
          return renderFactorySlot("conversation.approval.card", {
            requestKey: request.key,
            callId: request.callId,
            title: request.displayReason.en,
            description: "勾选后，本会话将记住对「" + request.reason + "」的选择。刷新页面可重置。",
            canAnswer: () => request.answerable,
            onAllow: () => request.answer("allowed-once"),
            onReject: () => request.answer("rejected"),
            remember: {
              onAllow: () => remember("allowed-once"),
              onReject: () => remember("rejected"),
            },
          });
        }
        ctx.slots.inject("conversation.composer", () =>
          ctx.slots.register(
            {
              name: "conversation.composer",
              priority: 0,
              select({ pendingInteraction: req }) {
                return req?.kind === "approval" &&
                  req.sessionId &&
                  req.callId &&
                  req.reason &&
                  req.displayReason?.en &&
                  tools.has(req.toolName)
                  ? req
                  : null;
              },
            },
            Approval,
          ),
        );
      },
    };
  },
  meta: () => ({}),
});
