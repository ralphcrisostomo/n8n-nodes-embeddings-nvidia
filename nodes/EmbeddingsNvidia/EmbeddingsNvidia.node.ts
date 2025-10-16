import {
	ILoadOptionsFunctions,
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	SupplyData,
	NodeConnectionTypes,
	NodeOperationError,
	INodePropertyOptions,
} from 'n8n-workflow';

type EmbeddingHTTPResponse = {
	data?: Array<{ embedding: number[] }>;
	model?: string;
};

export class EmbeddingsNvidia implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Embeddings NVIDIA (NIM)',
		name: 'embeddingsNvidia',
		group: ['transform'],
		icon: { light: 'file:EmbeddingsNvidia.svg', dark: 'file:EmbeddingsNvidia.svg' },
		version: 1,
		description: 'Generate text and image embeddings via NVIDIA NIM (OpenAI-compatible)',
		defaults: { name: 'Embeddings NVIDIA (NIM)' },
		inputs: [], // provider => no inbound items
		outputs: [NodeConnectionTypes.AiEmbedding], // exposes an embedding tool
		outputNames: ['Embeddings'],
		credentials: [{ name: 'nvidiaApi', required: true }],
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Embeddings'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://docs.api.nvidia.com/nim/reference/nvidia-llama-3_2-nemoretriever-300m-embed-v2-infer',
					},
				],
			},
		},

		properties: [
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getModels' },
				default: 'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1',
				description:
					'Select a model from <code>/v1/models</code>, or provide a custom model ID from the <a href="https://build.nvidia.com/models?q=embeddings" target="_blank">NVIDIA models catalog</a>. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				required: true,
			},
			{
				displayName: 'Encoding Format',
				name: 'encodingFormat',
				type: 'options',
				options: [
					{ name: 'Float', value: 'float' },
					{ name: 'Base64', value: 'base64' },
				],
				default: 'float',
			},
			{
				displayName: 'Truncate',
				name: 'truncate',
				type: 'options',
				options: [
					{ name: 'None', value: 'NONE' },
					{ name: 'Start', value: 'START' },
					{ name: 'End', value: 'END' },
				],
				default: 'NONE',
			},
		],
	};

	methods = {
		loadOptions: {
			async getModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const credentials = (await this.getCredentials('nvidiaApi')) as {
					baseUrl: string;
					apiKey?: string;
				};
				const baseUrl = (credentials.baseUrl || '').replace(/\/+$/, '');
				const resp = await fetch(`${baseUrl}/models`, {
					method: 'GET',
					headers: {
						'Content-Type': 'application/json',
						...(credentials.apiKey ? { Authorization: `Bearer ${credentials.apiKey}` } : {}),
					},
				});

				if (!resp.ok) {
					throw new NodeOperationError(
						this.getNode(),
						`Failed to fetch models: ${resp.status} ${resp.statusText}`,
						{ itemIndex: 0 },
					);
				}

				const result = (await resp.json()) as { data?: Array<{ id: string }> };
				return (result.data ?? []).map((m) => ({ name: m.id, value: m.id }));
			},
		},
	};

	// Embedding provider for Vector Store / Agent nodes
	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = (await this.getCredentials('nvidiaApi')) as {
			baseUrl: string;
			apiKey?: string;
		};
		const baseUrl = (credentials.baseUrl || '').replace(/\/+$/, '');
		const url = `${baseUrl}/embeddings`;

		const model = this.getNodeParameter('model', itemIndex) as string;
		const truncate = this.getNodeParameter('truncate', itemIndex, 'NONE') as string;
		const encodingFormat = this.getNodeParameter('encodingFormat', itemIndex, 'float') as
			| 'float'
			| 'base64';

		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (credentials.apiKey) headers.Authorization = `Bearer ${credentials.apiKey}`;

		// Add input_type per-call; don't override if user already supplied it in extraBody.
		const call = async (texts: string[], inputType?: 'query' | 'passage') => {
			if (!Array.isArray(texts) || texts.length === 0) {
				throw new NodeOperationError(this.getNode(), 'No text provided to embed', { itemIndex });
			}

			/**
			 * Refs: https://build.nvidia.com/nvidia/llama-3_2-nemoretriever-1b-vlm-embed-v1?snippet_tab=Try
			 * Example body:
			 *    input=["What is the civil caseload in South Dakota courts?"],
			 *     model="nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1",
			 *     encoding_format="float",
			 *     extra_body={"modality": ["text"], "input_type": "query", "truncate": "NONE"}
			 */
			const body: Record<string, unknown> = {
				model,
				input: texts,
				modality: Array.isArray(texts) ? texts.map(() => 'text') : ['text'],
				encoding_format: encodingFormat,
				truncate: truncate,
			};

			// If server requires input_type and user didn't specify, set it based on the call context.
			if (!('input_type' in body) && inputType) {
				body.input_type = inputType;
			}

			console.log(JSON.stringify({ body }, null, 2));

			const payload: any = {
				method: 'POST',
				url,
				headers,
				body,
				json: true,
			};

			console.log(JSON.stringify({ payload }, null, 2));
			const res = (await this.helpers.httpRequest(payload)) as EmbeddingHTTPResponse;

			console.log('data.length: ', res?.data?.length);
			console.log(JSON.stringify({ res }, null, 0));

			if (!res?.data) {
				throw new NodeOperationError(
					this.getNode(),
					'Embedding API returned unexpected data shape',
					{ itemIndex },
				);
			}
			return res.data.map((d) => d.embedding);
		};

		const embeddings = {
			model,
			embedQuery: async (text: string): Promise<number[]> => (await call([text], 'query'))[0],
			embedDocuments: async (docs: string[]): Promise<number[][]> => call(docs, 'passage'),
		};

		return {
			response: {
				...embeddings,
			},
		};
	}
}
