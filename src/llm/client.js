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

  async send(payload, options={}){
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

    const res = await axios.post(this.url, body, {
      headers,
      responseType: 'json'
    });

    return res.data.response || res.data.result || res.data.reply || res.data.text;
  }

  async generate(prompt, options = {}) {
    // const cleanedPrompt = prompt.replace(/\n/g, '\\n').replace(/"/g, '\\"');
    const payload = {
      prompt,
      model: this.model,
      ...options,
    };

    return this.send(payload, options);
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
    
    return this.send(payload, options);
  }
}
