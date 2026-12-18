// One generation at a time. Yield after each individual extraction or identification.
const interactive = [];
const background = [];
let running = false;

async function drain() {
  if (running) return;
  running = true;
  try {
    while (interactive.length || background.length) {
      const { task, resolve, reject } = interactive.shift() ?? background.shift();
      try { resolve(await task()); } catch (error) { reject(error); }
    }
  } finally {
    running = false;
  }
}

export function scheduleGeneration(task, priority = 'interactive') {
  if (interactive.length + background.length >= 32) {
    return Promise.reject(Object.assign(new Error('Generation queue full'), { status: 429 }));
  }
  return new Promise((resolve, reject) => {
    const queue = priority === 'interactive' ? interactive : background;
    queue.push({ task, resolve, reject });
    void drain();
  });
}
