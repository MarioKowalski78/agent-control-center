FROM mcr.microsoft.com/playwright:v1.57.0-noble

# Die Browser sind im Basisimage enthalten. Ergänze das dazu passende
# Playwright-Paket einmalig, damit Skripte aus /artifacts es direkt laden können.
RUN npm install --prefix /opt/playwright --omit=dev --no-audit --no-fund playwright@1.57.0

ENV NODE_PATH=/opt/playwright/node_modules
ENV PATH=/opt/playwright/node_modules/.bin:${PATH}
