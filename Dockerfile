FROM node:24-alpine
WORKDIR /app
COPY *.js package.json ./
CMD ["node", "--no-warnings", "start.js"]
