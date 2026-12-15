The agent can show images and prompts together in a reply. Variations of one prompt appear in a grid. A batch with different prompts gets a card for each job and a shared gallery.

## In the thread

- Expand a prompt or copy the text or a PNG preview from a result card.
- Review paid requests before they go to OpenAI. Approve once, allow future requests in this thread or turn off confirmations across all threads.
- Track elapsed time and completed images above the composer.

## Agent interface

The plugin registers one tool, `openai_images`, through the bb Plugin SDK. It returns local file paths so the agent can use the images in your project. The conversation model and image model are independent.

## Requirements

Requires bb 0.52 or later, a provider that supports bb agent tools and a workspace on the bb server machine. In **Settings → Plugins → OpenAI Images**, add your [OpenAI API key](https://platform.openai.com/api-keys). OpenAI charges for [API usage](https://openai.com/api/pricing/). Prompts and selected input images go directly to OpenAI.
