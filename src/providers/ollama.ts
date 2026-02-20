import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { Provider, ProviderRunOptions, ProviderMessage, ProviderAuthStatus, ProviderQueryResult, RunHandle } from './types.js';
import { tools as agentTools } from '../tools/index.js';
import { getSecretStorageBackend } from '../auth/keychain.js';

// Types for Ollama API
type OllamaMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: {
    function: {
      name: string;
      arguments: Record<string, unknown>;
    };
  }[];
};

type OllamaChatResponse = {
  model: string;
  created_at: string;
  message: {
    role: string;
    content: string;
    images?: string[] | null;
    tool_calls?: {
      function: {
        name: string;
        arguments: Record<string, unknown>;
      };
    }[];
  };
  done: boolean;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
};

export class OllamaProvider implements Provider {
  readonly name = 'ollama';

  constructor() {}

  async checkReady(): Promise<{ ready: boolean; reason?: string }> {
    try {
        const host = process.env.OLLAMA_HOST || 'http://localhost:11434';
        const res = await fetch(`${host}/api/version`);
        if (res.ok) {
            return { ready: true };
        }
        return { ready: false, reason: `Ollama at ${host} responded with status ${res.status}` };
    } catch (err) {
        return { ready: false, reason: `Could not connect to Ollama: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  async getAuthStatus(): Promise<ProviderAuthStatus> {
    return {
      authenticated: true,
      method: 'api_key', // Mocking auth since it's local
      identity: 'Ollama (local)',
      storageBackend: getSecretStorageBackend(),
    };
  }

  async loginWithApiKey(_apiKey: string): Promise<ProviderAuthStatus> {
    return this.getAuthStatus();
  }

  async *query(opts: ProviderRunOptions): AsyncGenerator<ProviderMessage, ProviderQueryResult, unknown> {
    const host = opts.config.provider.ollama?.host || process.env.OLLAMA_HOST || 'http://localhost:11434';
    const model = opts.config.provider.ollama?.model || opts.model || 'llama3.1';

    // Convert tools to JSON schema
    const ollamaTools = agentTools.map(t => {
        // We assume t.inputSchema is the Zod shape definition
        const parameters = zodToJsonSchema(z.object(t.inputSchema as any) as any);
        return {
            type: 'function' as const,
            function: {
                name: t.name,
                description: t.description,
                parameters,
            }
        };
    });

    const messages: OllamaMessage[] = [];
    if (opts.systemPrompt) {
        messages.push({ role: 'system', content: opts.systemPrompt });
    }

    const sessionId = opts.resumeId || `ollama-${Date.now()}`;
    yield { type: 'system', subtype: 'init', session_id: sessionId, model } as ProviderMessage;

    // Input queue for interactive sessions
    const inputQueue: string[] = [opts.prompt];
    let waitForInput: ((msg: string) => void) | null = null;
    let closed = false;

    const handle: RunHandle = {
        get active() { return !closed; },
        inject(text: string): boolean {
            if (closed) return false;
            if (waitForInput) {
                const resolve = waitForInput;
                waitForInput = null;
                resolve(text);
            } else {
                inputQueue.push(text);
            }
            return true;
        },
        close() {
            closed = true;
            if (waitForInput) {
                const resolve = waitForInput;
                waitForInput = null;
                resolve('');
            }
        },
    };

    opts.onRunReady?.(handle);

    let result = '';
    let usage = { inputTokens: 0, outputTokens: 0, totalCostUsd: 0 };

    try {
        while (!closed) {
            if (opts.abortController?.signal.aborted) break;

            let userInput = '';
            if (inputQueue.length > 0) {
                userInput = inputQueue.shift()!;
            } else {
                userInput = await new Promise<string>(resolve => {
                    waitForInput = resolve;
                });
            }

            if (closed || !userInput) break;

            messages.push({ role: 'user', content: userInput });

            // Main conversation loop (handling tool calls)
            while (true) {
                if (opts.abortController?.signal.aborted) break;

                const response = await fetch(`${host}/api/chat`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model,
                        messages,
                        stream: true,
                        tools: ollamaTools,
                    }),
                    signal: opts.abortController?.signal,
                });

                if (!response.ok || !response.body) {
                     throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();

                let currentContent = '';
                let currentToolCalls: any[] = [];
                let done = false;

                try {
                    while (!done) {
                        const { value, done: readerDone } = await reader.read();
                        if (readerDone) {
                            done = true;
                            break;
                        }
                        const chunk = decoder.decode(value, { stream: true });
                        const lines = chunk.split('\n').filter(Boolean);

                        for (const line of lines) {
                            try {
                                const json = JSON.parse(line) as OllamaChatResponse;
                                if (json.done) {
                                    usage.inputTokens += json.prompt_eval_count || 0;
                                    usage.outputTokens += json.eval_count || 0;
                                }

                                // Handle content
                                if (json.message.content) {
                                    const delta = json.message.content;

                                    if (currentContent === '' && delta) {
                                        yield { type: 'content_block_start', content_block: { type: 'text' } } as ProviderMessage;
                                    }

                                    if (delta) {
                                        currentContent += delta;
                                        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } } as ProviderMessage;
                                    }
                                }

                                // Handle tool calls
                                if (json.message.tool_calls && json.message.tool_calls.length > 0) {
                                     if (currentContent && !json.message.content) {
                                         // If we had content but now seeing tool calls, stop content block
                                         // (assuming content is done or interleaved safely)
                                         // Ollama usually sends content then tool calls.
                                     }
                                     // We accumulate tool calls
                                     currentToolCalls.push(...json.message.tool_calls);
                                }
                            } catch (e) {
                                console.error('Error parsing Ollama chunk', e);
                            }
                        }
                    }
                } finally {
                    reader.releaseLock();
                }

                if (currentContent) {
                     yield { type: 'content_block_stop' } as ProviderMessage;
                     messages.push({ role: 'assistant', content: currentContent });
                     result = currentContent;
                }

                // Handle tool calls execution
                if (currentToolCalls.length > 0) {
                    // Check if we need to push a message for the tool calls
                    if (currentContent) {
                        // We already pushed a message with content.
                        // Let's update the last message to include tool_calls.
                        const lastMsg = messages[messages.length - 1];
                        if (lastMsg.role === 'assistant') {
                            lastMsg.tool_calls = currentToolCalls;
                        }
                    } else {
                        messages.push({
                            role: 'assistant',
                            content: '',
                            tool_calls: currentToolCalls
                        });
                    }

                    for (const call of currentToolCalls) {
                        const toolName = call.function.name;
                        const args = call.function.arguments;
                        const toolId = `call_${Math.random().toString(36).slice(2)}`;

                        // Yield tool use event
                        yield {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: toolId, name: toolName }
                        } as ProviderMessage;

                        yield {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) }
                        } as ProviderMessage;

                        yield { type: 'content_block_stop' } as ProviderMessage;

                        yield {
                            type: 'assistant',
                            message: {
                                role: 'assistant',
                                content: [{ type: 'tool_use', id: toolId, name: toolName, input: args }]
                            }
                        } as ProviderMessage;

                        // Execute tool
                        const toolDef = agentTools.find(t => t.name === toolName);
                        let toolResult = '';
                        let isError = false;

                        if (toolDef) {
                            try {
                                const output = await (toolDef as any).execute(args);

                                if (output.content) {
                                    toolResult = Array.isArray(output.content)
                                        ? output.content.map((c: any) => c.text).join('\n')
                                        : String(output.content);
                                } else {
                                     toolResult = JSON.stringify(output);
                                }
                            } catch (err) {
                                isError = true;
                                toolResult = `Error executing tool ${toolName}: ${err}`;
                            }
                        } else {
                            isError = true;
                            toolResult = `Tool ${toolName} not found.`;
                        }

                        // Yield tool result
                        yield {
                            type: 'result',
                            subtype: 'tool_result',
                            tool_use_id: toolId,
                            content: [{ type: 'text', text: toolResult }],
                            is_error: isError,
                        } as ProviderMessage;

                        // Add result to messages
                        messages.push({
                            role: 'tool',
                            content: toolResult,
                        });
                    }
                    // Loop continues to send results back to Ollama
                } else {
                    // No tool calls, conversation turn complete
                    break;
                }
            } // End of tool loop
            // Turn complete
            yield {
              type: 'result',
              result,
              session_id: sessionId,
              usage,
            } as ProviderMessage;

        } // End of input loop
    } finally {
        closed = true;
    }

    return {
      result,
      sessionId,
      usage,
    };
  }
}
