import axios from "axios";
import { config } from "../../../../config/index.js";
import FormData from "form-data";
import { toMetaHttpError } from "../utils/meta-error.util.js";

/** Every failure leaves here as an HttpError with a readable message (see meta-error.util). */
export class WhatsappApiClient {
  private url(endpoint: string) {
    return `${config.meta.GRAPH_BASE_URL}/${config.meta.GRAPH_VERSION}${endpoint}`;
  }

  protected async post(endpoint: string, accessToken: string, payload: any) {
    try {
      const { data } = await axios.post(this.url(endpoint), payload, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      });
      return data;
    } catch (error) {
      throw toMetaHttpError(error, "send this to WhatsApp");
    }
  }

  protected async get(endpoint: string, accessToken: string) {
    try {
      const { data } = await axios.get(this.url(endpoint), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return data;
    } catch (error) {
      throw toMetaHttpError(error, "load this from WhatsApp");
    }
  }

  protected async delete(endpoint: string, accessToken: string) {
    try {
      const { data } = await axios.delete(this.url(endpoint), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return data;
    } catch (error) {
      throw toMetaHttpError(error, "update WhatsApp");
    }
  }

  protected async postBinary(
    endpoint: string,
    accessToken: string,
    payload: Buffer,
    headers: Record<string, string>,
  ) {
    try {
      const { data } = await axios.post(this.url(endpoint), payload, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...headers,
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });
      return data;
    } catch (error) {
      throw toMetaHttpError(error, "upload this file to WhatsApp");
    }
  }

  protected async postFormData(
    endpoint: string,
    accessToken: string,
    form: FormData,
  ) {
    try {
      const { data } = await axios.post(this.url(endpoint), form, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...form.getHeaders(),
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });
      return data;
    } catch (error) {
      throw toMetaHttpError(error, "upload this file to WhatsApp");
    }
  }

  protected async download(url: string, accessToken: string) {
    try {
      const { data, headers } = await axios.get(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        responseType: "arraybuffer",
      });

      return {
        buffer: Buffer.from(data),
        contentType: headers["content-type"],
        contentLength: headers["content-length"],
      };
    } catch (error) {
      throw toMetaHttpError(error, "download this media from WhatsApp");
    }
  }
}
