# Tokemizer SDKs

Use the Tokemizer API from your own code to shrink prompts and context before they reach your LLM.

| Language | Package | Install |
|---|---|---|
| Python 3.10+ | [`tokemizer-sdk`](https://pypi.org/project/tokemizer-sdk/) | `pip install tokemizer-sdk` |
| Node.js 18+ / TypeScript | [`@tokemizer/sdk`](https://www.npmjs.com/package/@tokemizer/sdk) | `npm install @tokemizer/sdk` |

## 1. Get an API key

Sign in at [tokemizer.com](https://www.tokemizer.com), create an API key in the dashboard, and put it in your environment as `TOKEMIZER_API_KEY`. Keep the key out of source code.

macOS / Linux:

```bash
export TOKEMIZER_API_KEY="your-key"
```

Windows PowerShell:

```powershell
$env:TOKEMIZER_API_KEY = "your-key"
```

## 2. Python

Install into your project's virtual environment:

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\Activate.ps1
pip install tokemizer-sdk
```

Create `quickstart.py`:

```python
import os

from tokemizer_sdk import TokemizerClient

client = TokemizerClient(
    base_url="https://www.tokemizer.com/api/v1",
    api_key=os.environ["TOKEMIZER_API_KEY"],
)

result = client.optimize_prompt(
    "Please could you kindly summarize the following text in a short and concise way: "
    "The quarterly report shows revenue grew 12 percent while costs stayed flat.",
    prompt_retention=False,
)
print(result["optimized_output"])
```

Run it:

```bash
python quickstart.py
```

You should see a shorter version of the prompt.

### Optional extras

| Install | Adds |
|---|---|
| `pip install "tokemizer-sdk[mcp]"` | `tokemizer-local-mcp` helper for Cursor, Antigravity, Copilot, VS Code, Gemini CLI and Junie |
| `pip install "tokemizer-sdk[mcp,index]"` | The helper plus the Python / TypeScript repository map |

Install the `mcp` extra on the machine or container where your agent runs, then see the agent setup in [README.md](README.md). Check the helper's connection with:

```bash
tokemizer-local-mcp --check-connection
```

## 3. Node.js / TypeScript

```bash
npm install @tokemizer/sdk
```

The package is an ES module with bundled TypeScript types. Create `quickstart.mjs` (or use `import` in a `.ts` file):

```js
import { TokemizerClient } from "@tokemizer/sdk";

const client = new TokemizerClient({
  baseUrl: "https://www.tokemizer.com/api/v1",
  apiKey: process.env.TOKEMIZER_API_KEY,
});

const result = await client.optimizePrompt(
  "Please could you kindly summarize the following text in a short and concise way: " +
    "The quarterly report shows revenue grew 12 percent while costs stayed flat.",
  { promptRetention: false },
);
console.log(result.optimized_output);
```

Run it:

```bash
node quickstart.mjs
```

## 4. Use it with your LLM call

Send `optimized_output` to your model in place of the original prompt:

```python
from openai import OpenAI

llm = OpenAI()
compact = client.optimize_prompt(long_prompt, prompt_retention=False)["optimized_output"]
reply = llm.chat.completions.create(
    model="your-model",
    messages=[{"role": "user", "content": compact}],
)
```

Both SDKs also include `optimize_prompts` / `optimizePrompts` for batches, plus coding-context, tool-output and file-context helpers.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `401` or `403` | The API key is missing, mistyped or revoked. Check `TOKEMIZER_API_KEY` in the same terminal that runs your code. |
| `python` / `pip` not recognized (Windows) | Use `py -m pip install tokemizer-sdk`, or reinstall Python with **Add python.exe to PATH** selected. |
| `ModuleNotFoundError: tokemizer_sdk` | The package is in a different environment. Activate your virtual environment and reinstall. |
| `require() of ES Module` / `Cannot use import statement` | Use `import`, name the file `.mjs`, or set `"type": "module"` in `package.json`. |
| `fetch is not defined` | Upgrade to Node.js 18 or newer. |

## Privacy and support

On paid plans, `prompt_retention=False` / `promptRetention: false` keeps only measurement metadata in your history instead of the prompt text. Free plans always retain prompt text. See the [privacy policy](https://www.tokemizer.com/privacy). For help, [contact support](https://www.tokemizer.com/contact).
