export const toolSchemas = {
  generate_image: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "Text description of the image to generate"
      },
      guidance: {
        type: "number",
        enum: [1, 1.5, 2, 2.5, 3, 3.5],
        default: 1
      },
      aspect_ratio: {
        type: "string",
        enum: ["1:1", "4:5", "16:9"],
        default: "1:1"
      },
      megapixels: {
        type: "string",
        enum: ["1"],
        default: "1"
      },
      go_fast: {
        type: "boolean",
        default: true
      }
    },
    required: ["prompt"]
  },

  // Add schemas for other tools here
  send_email: {
    type: "object",
    properties: {
      to: {
        type: "string",
        description: "Email address of the recipient"
      },
      subject: {
        type: "string",
        description: "Subject line of the email"
      },
      body: {
        type: "string",
        description: "Content of the email"
      }
    },
    required: ["to", "subject", "body"]
  },

  brave_web_search: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Search query (max 400 chars, 50 words)"
      },
      count: {
        type: "number",
        minimum: 1,
        maximum: 20,
        default: 10
      }
    },
    required: ["query"]
  },

  sam_init: {
    type: "object",
    properties: {
      project_name: {
        type: "string",
        description: "Name of the SAM application that will be created"
      },
      runtime: {
        type: "string",
        description: "Lambda runtime identifier such as python3.10 or nodejs20.x"
      },
      project_directory: {
        type: "string",
        description: "Absolute path to the directory where the project should be initialized"
      },
      dependency_manager: {
        type: "string",
        description: "Dependency manager to use (pip, npm, etc.)"
      },
      architecture: {
        type: "string",
        enum: ["x86_64", "arm64"],
        default: "x86_64"
      },
      package_type: {
        type: "string",
        enum: ["Zip", "Image"],
        default: "Zip"
      },
      application_template: {
        type: "string",
        description: "Template identifier such as hello-world"
      },
      application_insights: {
        type: "boolean",
        description: "Enable CloudWatch Application Insights"
      },
      no_application_insights: {
        type: "boolean",
        description: "Disable CloudWatch Application Insights"
      },
      base_image: {
        type: "string",
        description: "Container image to use when package_type is Image"
      },
      config_env: {
        type: "string",
        description: "Configuration environment name used by sam init"
      },
      config_file: {
        type: "string",
        description: "Absolute path to SAM configuration file"
      },
      debug: {
        type: "boolean",
        description: "Enable SAM CLI debug logging"
      },
      extra_content: {
        type: "string",
        description: "Override cookiecutter parameters as JSON"
      },
      location: {
        type: "string",
        description: "Template location (Git, HTTPS, or local zip path)"
      },
      save_params: {
        type: "boolean",
        description: "Persist parameters to samconfig.toml"
      },
      tracing: {
        type: "boolean",
        description: "Enable AWS X-Ray tracing"
      },
      no_tracing: {
        type: "boolean",
        description: "Disable AWS X-Ray tracing"
      }
    },
    required: ["project_name", "project_directory", "dependency_manager"]
  },

  sam_local_invoke: {
    type: "object",
    properties: {
      project_directory: {
        type: "string",
        description: "Absolute path to the SAM project directory to invoke"
      },
      resource_name: {
        type: "string",
        description: "Logical resource name of the Lambda function to invoke"
      },
      template_file: {
        type: "string",
        description: "Optional absolute path to a SAM template file (defaults to template.yaml)"
      },
      event_file: {
        type: "string",
        description: "Optional absolute path to a JSON file containing the event payload"
      },
      event_data: {
        type: "string",
        description: "Optional inline JSON event payload"
      },
      environment_variables_file: {
        type: "string",
        description: "Optional absolute path to a JSON file with environment variables"
      },
      docker_network: {
        type: "string",
        description: "Optional Docker network name for the container"
      },
      container_env_vars: {
        type: "object",
        additionalProperties: {
          type: "string"
        },
        description: "Key/value pairs for container environment variables"
      },
      parameter: {
        type: "object",
        additionalProperties: {
          type: "string"
        },
        description: "Template parameter overrides"
      },
      log_file: {
        type: "string",
        description: "Optional absolute path where logs should be written"
      },
      layer_cache_basedir: {
        type: "string",
        description: "Optional directory used for caching Lambda layers"
      },
      region: {
        type: "string",
        description: "Optional AWS region (e.g. us-east-1)"
      },
      profile: {
        type: "string",
        description: "Optional AWS profile name"
      }
    },
    required: ["project_directory", "resource_name"]
  }
}
