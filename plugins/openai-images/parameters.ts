// OpenAI Images tool contract; validated before reading credentials.
export const single = {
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
      "default": "auto",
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
      "description": "Local PNG/JPEG/WebP paths for edits, including SVG output. No SVG inputs.",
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
      "description": "PNG with transparent pixels; match first image after orientation, each ≤16,777,216 pixels; excludes mask.",
      "type": "string"
    },
    "mask": {
      "description": "Local PNG with alpha, same dimensions as first image; excludes markup.",
      "type": "string"
    },
    "model": {
      "type": "string"
    },
    "moderation": {
      "default": "auto",
      "enum": [
        "low",
        "auto"
      ],
      "type": "string"
    },
    "n": {
      "description": "Variations per prompt. SVG: 1.",
      "default": 1,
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
      "description": "Overrides preference. Project: output/imagegen.",
      "type": "string",
      "enum": ["thread", "project"]
    },
    "output_dir": {
      "description": "Local folder, relative to workspace or absolute. Excludes save_to.",
      "type": "string"
    },
    "output_format": {
      "default": "png",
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
      "description": "gpt-image-2: auto, low, medium or high. 2.5/2.6 also support xhigh and max.",
      "default": "auto",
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
    "safety_identifier": {
      "description": "Hashed user ID.",
      "maxLength": 128,
      "type": "string"
    },
    "size": {
      "description": "auto or WIDTHxHEIGHT. GIF: positive multiples of 16; model limits apply. GPT Image 2/2.5/2.6 PNG/JPEG/WebP: sides divisible by 16, max 3840 px, aspect ratio up to 3:1, 655360–8294400 pixels.",
      "type": "string"
    },
    "svg": {
      "description": "SVG output only (generate or edit, n=1, no compression). Supply svg.model only when SVG model selection is enabled; otherwise omit svg.",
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
    "action",
    "prompt"
  ],
  "additionalProperties": false
};

// The Pi bridge does not resolve $ref. Reuse all validation rules, but don't
// repeat field documentation or inject defaults into inherited overrides.
function overrides(schema:Record<string,unknown>):Record<string,unknown> {
  const {description:_,default:__,properties,...rules}=schema;
  if (properties) rules.properties=Object.fromEntries(
    Object.entries(properties as Record<string,Record<string,unknown>>).map(([key,value])=>[key,overrides(value)]),
  );
  return rules;
}

export default {
  ...single,
  required: ['action'],
  properties: {
    ...single.properties,
    requests: {
      type:'array', minItems:1,
      description:'Paid jobs inherit top-level fields. Override per job.',
      items:overrides({...single,required:[]}),
    },
  },
};
