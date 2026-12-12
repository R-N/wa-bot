import axios from 'axios';
import crypto from 'crypto';
import { PromptBuilder } from './prompt.js';
import { readLlmSecret } from '../settings.js';

export class LLMClient {
  constructor({ url, role, model=null, headers={}, hmacSecret }) {
    this.url = url;
    this.model = model;
    this.hmacSecret = hmacSecret;
    this.promptBuilder = new PromptBuilder(role);
    this.headers = {
      'Content-Type': 'application/json',
      ...headers,
    };
  }

  async send(payload) {
    // Serialize ourselves so the HMAC is computed over the exact bytes sent.
    const body = JSON.stringify(payload);
    const headers = { ...this.headers };
    const secret = this.hmacSecret === undefined ? await readLlmSecret() : this.hmacSecret;
    if (secret) {
      headers['X-HMAC-SIGNATURE'] = crypto
        .createHmac('sha256', secret)
        .update(body)
        .digest('hex');
    }

    const { data } = await axios.post(this.url, body, {
      headers,
      responseType: 'json',
      timeout: 120_000,
    });

    return {
      text: data.response || data.result || data.reply || data.text,
      finishReason: data.finish_reason ?? data.diagnostics?.finish_reason,
      diagnostics: data.diagnostics,
    };
  }

  async generate(prompt, options = {}) {
    // const cleanedPrompt = prompt.replace(/\n/g, '\\n').replace(/"/g, '\\"');
    const payload = {
      prompt,
      model: this.model,
      ...options,
    };

    return this.send(payload);
  }

  async generateReply(chatHistory, article=null, options={}){
    // const prompt = this.promptBuilder.getQwenPrompt(article, chatHistory);
    // return this.generate(prompt, options);

    const payload = {
      role: this.promptBuilder.role,
      chat_history: chatHistory,
      article: article,
      model: this.model,
      ...options,
    }
    
    return this.send(payload);
  }
}
