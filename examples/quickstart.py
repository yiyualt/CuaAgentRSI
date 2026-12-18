from cua_rsi import load_example

trace = load_example("calculator")
print(trace.task)
print(len(trace.steps), [step.action for step in trace.steps])
print(trace.result)
