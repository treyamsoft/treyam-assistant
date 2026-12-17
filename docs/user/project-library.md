# Project library

Every project has a library: files you want to keep from its threads, such as a report an agent wrote for you or a document you want every thread to use. Any thread in the project can list, read, save, and delete library files, with every provider, through TREYAM's own tools.

## Save and find files

Ask in plain words: "save the release notes to the library" or "use the brand guide from the library". Agents save deliverables you asked for and leave scratch work out. A file keeps the path it was saved under, such as `reports/q3.md`; saving to the same path replaces it.

## Where files are stored

By default the library lives on the TREYAM server, under `userdata/project-library`. Each project can instead keep its files in:

- **Google Drive**: files go to `My Drive/TREYAM/<project>`. TREYAM only asks for access to files it creates, and deleting a library file moves it to the Drive trash. You need a Google OAuth client and a refresh token for now.
- **S3-compatible storage**: Amazon S3, Cloudflare R2, MinIO, Backblaze B2, and others, using a bucket, region, endpoint, and an access key.

Ask an agent to switch, for example "keep this project's library in my R2 bucket". The agent asks for keys in a private secret card, never in chat. TREYAM copies every file to the new place first and only switches when all of them arrived, so a failed switch leaves the library where it was. Switching back works the same way.

## Things to know

- A file can be up to 50 MB, and a library holds up to 5,000 files.
- The library belongs to one project on one environment. Threads in other projects do not see it.
- Agents can also save a file from their workspace and download a library file into it.
