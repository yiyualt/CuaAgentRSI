window.__ModuleLoader__.load({
  id: "cua-test-trajectory",
  factory(require) {
    const React = require("react");
    function Page() {
      const [result, setResult] = React.useState("Loading");
      React.useEffect(() => {
        fetch("/api/cua/summary")
          .then((r) => r.json())
          .then((data) => setResult(JSON.stringify(data, null, 2)))
          .catch(() => setResult("Unavailable"));
      }, []);
      return React.createElement("pre", { "data-testid": "summary" }, result);
    }
    return {
      inject: ["slots"],
      apply(ctx) {
        const id = "cua-trajectory";
        ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: id }, Page));
        ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register(
            {
              name: "sidebar.panellist",
              id,
              order: 10,
              label: () => "Test trajectory",
            },
            () => React.createElement("span", null, "T"),
          ),
        );
      },
    };
  },
  meta: () => ({}),
});
