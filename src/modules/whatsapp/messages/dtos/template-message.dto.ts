export class TemplateMessageDto {
  template!: {
    name: string;
    parameter_format?: "POSITIONAL" | "NAMED";
    language: {
      code: string;
    };
    components?: Array<{
      type: string;
      parameters?: Array<{
        type: string;
        text?: string;
      }>;
    }>;
  };

  constructor(data: any) {
    this.template = data.template;
  }

  validate() {
    if (!this.template) {
      throw new Error("Template is required.");
    }

    if (!this.template.name) {
      throw new Error("Template name is required.");
    }

    if (!this.template.language?.code) {
      throw new Error("Template language is required.");
    }

    // Older clients send Kyra's own labels ("Name" / "Number").
    if (this.template.parameter_format) {
      const format = String(this.template.parameter_format).toUpperCase();
      this.template.parameter_format = (format === "NAME" ? "NAMED" : format === "NUMBER" ? "POSITIONAL" : format) as "NAMED" | "POSITIONAL";
    }

    if (
      this.template.parameter_format &&
      !["POSITIONAL", "NAMED"].includes(this.template.parameter_format)
    ) {
      throw new Error("Invalid template parameter format.");
    }

    return this;
  }
}
