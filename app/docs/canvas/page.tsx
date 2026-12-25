import type { Metadata } from "next";
import Link from "next/link";

import SitePage from "@/components/SitePage";
import DocsNav from "../DocsNav";

export const metadata: Metadata = {
  title: "Use the canvas | Wirely",
  description:
    "Compare the pages your agent writes, edit elements by hand, send one element back to your agent, link pages into a prototype, collect comments, and export.",
  alternates: { canonical: "/docs/canvas" },
};

export default function CanvasDocsPage() {
  return (
    <SitePage
      title="Use the canvas"
      nav={<DocsNav current="/docs/canvas" />}
      intro={
        <p>
          Every project opens on a canvas you can pan and zoom. Your agent writes pages onto it,
          and you compare them, change them, and pick the one to build.
        </p>
      }
    >
      <h2>Pages</h2>
      <p>
        Every page on the canvas is HTML that your agent wrote. Each one has a desktop or mobile
        frame, and you edit it directly on the canvas.
      </p>

      <h2>Compare directions</h2>
      <p>
        Ask your agent for several layouts of one screen. They land next to each other as they
        are written. To look closer, open a page&apos;s menu and pick <strong>Compare</strong>.
        You can see two pages side by side, overlaid, or as a difference where everything that
        matches turns black.
      </p>

      <h2>Edit by hand</h2>
      <ul>
        <li>Click any element to change its text, colors, size, spacing, radius, and shadow.</li>
        <li>Drag to reorder, drag the handles to resize, and double-click text to type into it.</li>
        <li>Moves snap to nearby edges and centers. Hold Alt to see distances.</li>
        <li>
          Open a page in the pages panel to see its layers. You can hide, nest, duplicate, and
          delete them there.
        </li>
        <li>The frame, square, circle, and text tools add new elements. Cmd+Z undoes any change.</li>
        <li>The pen tool draws on any page and edits shapes on vector pages.</li>
        <li>A page&apos;s history lists earlier versions you can go back to.</li>
      </ul>

      <h2>Reuse a component</h2>
      <p>
        Pick a nav, a footer, or a card and choose <strong>Create component</strong>, or ask your
        agent to make one. Put copies on any page from the Components folder. A change to the
        component reaches every copy, and each copy keeps the text, links, and styles you changed
        in it. To change what is inside one copy, choose <strong>Detach</strong> first.
      </p>

      <h2>Send one element to your agent</h2>
      <p>
        Pick an element and copy its link. Paste the link into your agent with the change you
        want. The agent edits that element and leaves the rest of the page alone.
      </p>
      <p>
        If you changed a page by hand, your agent can ask what changed since it last wrote the
        page, so it does not overwrite your edits.
      </p>

      <h2>Build a prototype</h2>
      <p>
        Link pages together by hand or ask your agent to do it. Press <strong>Play</strong> to
        click through them, or present them full screen.
      </p>

      <h2>Work with your team</h2>
      <p>
        Press <strong>Share</strong>, type a teammate&apos;s email, and send them the link Wirely
        copies. It sends no email itself. The link only works for someone who signs in with that
        email. They edit the same canvas as you, and their agent finds the project too. If you both
        change one frame, both changes are kept. You can remove someone at any time, and they lose
        access right away. Only you can delete the project, its pages, images, and components, or
        frames someone else made.
      </p>

      <h2>Collect feedback</h2>
      <p>
        Press C and click any element to pin a comment. Send a review link so other people can
        pin comments too. They sign in to Wirely to open it. Ask your agent to fix the comments
        on a project, and it reads each one, makes the change, and resolves yours. Comments from
        other people stay open until you click Resolve, send them to your agent, or ask it to
        resolve them.
      </p>
      <p>
        To stay on the canvas, ask your agent to wait for your feedback, or press{" "}
        <strong>Copy prompt</strong> in the Comments panel and paste it. Then press the robot
        button, or Cmd+Enter, when you comment. The agent makes the change and resolves the
        comment. It stops waiting after about 13 quiet minutes, and comments you send later are
        kept until it waits again.
      </p>

      <h2>Pixel art</h2>
      <p>
        Press + at the top right and pick a grid size, or ask your agent to draw a sprite. With
        the pen (P) on a sprite you get a pencil, eraser, fill, and color picker. Your agent can
        read what you drew and change parts of it. Right-click the frame to download it at its
        real size with a transparent background.
      </p>

      <h2>Social posts</h2>
      <p>
        The + menu also has common sizes for posts, stories, link cards, and thumbnails. Ask your
        agent for a post and it makes a frame of that exact size. Anything past the edge is cut
        off, as it is in the image you post. Right-click the frame to download a PNG or JPG.
      </p>

      <h2>Use your own images</h2>
      <p>
        Upload images to the project&apos;s Assets folder, or ask your agent to upload one from
        your disk.
      </p>

      <h2>Check the build against the design</h2>
      <p>
        After your agent builds a page in your codebase, it can capture that page from your
        running app. Wirely sends back what differs from the design: missing or reworded copy,
        fonts, sizes, colors, and the areas whose pixels differ most. The agent fixes them and
        checks again. <Link href="/docs/security">Security</Link> explains what the capture
        script does on your machine.
      </p>

      <h2>Export</h2>
      <p>
        Copy a page as an image, HTML, or SVG. Download it as a PNG at 2x or 3x, or as a PDF.
      </p>
    </SitePage>
  );
}
