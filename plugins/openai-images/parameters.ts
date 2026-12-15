// No JSON Schema defaults: adapters must not fill omitted overrides before merging.
const job = {
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": [
        "generate",
        "edit"
      ]
    },
    "background": {
      "description": "Transparent needs PNG/WebP.",
      "enum": [
        "transparent",
        "opaque",
        "auto"
      ],
      "type": "string"
    },
    "complexity": {
      "description": "Planning effort, not quality.",
      "enum": [
        "low",
        "medium",
        "high"
      ],
      "type": "string"
    },
    "frame_count": {
      "description": "GIF only.",
      "maximum": 16,
      "minimum": 2,
      "type": "integer"
    },
    "frame_duration_ms": {
      "description": "GIF only.",
      "minimum": 20,
      "type": "integer"
    },
    "images": {
      "description": "Required for edits: local PNG/JPEG/WebP only, including for SVG output.",
      "type": "array",
      "items": {
        "type": "string"
      },
      "minItems": 1,
      "maxItems": 16
    },
    "input_fidelity": {
      "description": "Edit only; omit for gpt-image-2 (always high).",
      "enum": [
        "high",
        "low"
      ],
      "type": "string"
    },
    "markup": {
      "description": "Transparent PNG overlay matching oriented first image; ≤16777216 px each. No mask.",
      "type": "string"
    },
    "mask": {
      "description": "Alpha PNG matching first image dimensions. No markup.",
      "type": "string"
    },
    "model": {
      "type": "string"
    },
    "moderation": {
      "enum": [
        "low",
        "auto"
      ],
      "type": "string"
    },
    "n": {
      "description": "Variations per prompt. SVG: 1.",
      "maximum": 10,
      "minimum": 1,
      "type": "integer"
    },
    "output_compression": {
      "description": "JPEG/WebP only.",
      "maximum": 100,
      "minimum": 0,
      "type": "integer"
    },
    "save_to": {
      "type": "string",
      "description": "thread, project (output/imagegen), or explicit path (./icons, assets/img, /absolute/path)."
    },
    "output_format": {
      "enum": [
        "png",
        "webp",
        "jpeg",
        "gif",
        "svg"
      ],
      "type": "string"
    },
    "prompt": {
      "description": "Required per job after merging.",
      "maxLength": 32000,
      "minLength": 1,
      "type": "string"
    },
    "quality": {
      "description": "xhigh/max require 2.5/2.6.",
      "enum": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "auto"
      ],
      "type": "string"
    },
    "size": {
      "description": "auto or WxH. GIF: multiples of 16, model limits apply. GPT Image 2/2.5/2.6 PNG/JPEG/WebP: multiples of 16, ≤3840 per side, ≤3:1, 655360–8294400 px.",
      "type": "string"
    },
    "svg": {
      "description": "SVG only; no compression. Omit unless SVG model selection enabled.",
      "additionalProperties": false,
      "properties": {
        "model": {
          "minLength": 1,
          "type": "string"
        },
        "reasoning": {
          "additionalProperties": false,
          "properties": {
            "effort": {
              "enum": [
                "none",
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max"
              ],
              "type": "string"
            }
          },
          "type": "object"
        }
      },
      "required": [
        "model"
      ],
      "type": "object"
    }
  },
  "required": [
    "action"
  ],
  "additionalProperties": false
};

export const single = {...job, required: ['action', 'prompt']};

// Keep shared fields explicit for adapters that cannot resolve JSON Schema references.
const shared = ['prompt', 'images', 'size', 'quality', 'model', 'output_format', 'background', 'save_to', 'n'] as const;
const defaults = Object.fromEntries(shared.map(key => {
  const {description, ...rules}: {description?: string; type: string} = job.properties[key];
  return [key, rules];
}));

export default {
  type: 'object',
  additionalProperties: false,
  required: ['requests'],
  properties: {
    requests: {
      type: 'array', minItems: 1,
      description: 'One or more jobs. Each job overrides defaults for this call only.',
      items: job,
    },
    defaults: {type: 'object', additionalProperties: false, properties: defaults},
  },
};
