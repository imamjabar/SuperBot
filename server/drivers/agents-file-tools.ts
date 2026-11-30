export const READ_FILE_TOOL_DEFINITION = {
  name: "read_file",
  description:
    "Text of an attached file (path from its <attached-file> tag) or a workspace file: PDF, Word, PowerPoint, text, Markdown, HTML, JSON, code. Up to 12,000 characters a call; offset continues, find returns passages (' | ' for alternatives). Spreadsheets: data_load. to_computer: true also copies it to your Local VM's uploads folder.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      path: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "File path from an <attached-file> tag or a file in your workspace roots.",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "Character offset to continue from (the previous call's next offset).",
      },
      find: {
        type: "string",
        minLength: 2,
        maxLength: 200,
        description: "Words to search for; returns only the passages around them. Separate alternatives with ' | '.",
      },
      to_computer: {
        type: "boolean",
        description: "Also copy the file into your Local VM workspace (/home/cua/workspace/uploads/<name>) for Python or shell work.",
      },
    },
    required: ["path"],
  },
};
