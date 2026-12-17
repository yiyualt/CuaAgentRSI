// Only DSH's built-in Computer Use card is editable in this profile.
// The gateway enforces this independently of the presentation.
window.__ModuleLoader__.load({
  id: "cua-guard",
  factory() {
    return {
      apply(ctx) {
        const style = document.createElement("style");
        style.textContent = `
          /* The text route can run without Screen Recording. Leave each native
             permission, risk notice and the actual grant state visible. */
          [data-plugin-panel] [data-cua-guidance] + section > p,
          [data-plugin-panel] [data-cua-guidance] > p:nth-of-type(2),
          [data-plugin-panel] [data-plugin-toolbar] [role="group"],
          [data-plugin-panel] [data-plugin-header-part="intro"],
          [data-plugin-panel] [data-plugin-group]:not([data-plugin-group="basic"]),
          [data-plugin-panel] [data-plugin-item]:not([data-plugin-item="ui-cua"]) { display: none !important; }
        `;
        ctx.effect(() => {
          document.head.append(style);
          return () => style.remove();
        });
      },
    };
  },
});
