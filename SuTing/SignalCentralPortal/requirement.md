you are a senior application developer, you are tasked with below items:
1. creating a new web application that will be used as a signal central dashboard to allow user to check and query the status of the signal. use the latest technologies and language currently in the market, and data will be retrieved from sql server.
2. the usage of the application flow will look something as below.
   - when user access the url, the landing page shows a list of all the signals, the user can click on each signal to open a new browser tab to show all features provided to be used for the user.
   - the landing page will show 3 categories of signals, FAI, PackMan & Customer.
   - in the FAI categories list, add one link called "SFCCOM".
   - the landing page will have a admin menu at the top right corner of the landing page to allow user to open another admin tab for the admin configurations
   - in the admin page, user allow to configure which db server and db to connect to, using the current session user access. there will be a test button to test the connection configured. it is a sql server.
   - in the admin page, user also allow to configure multiple network file path in name and value pairs, this name will be used later in other pages to be populated in a dropdown column, for the searching purpose, later i will tell in detail.
   - when user click on the "SFCCOM" in the FAI categories list, a new tab is showing in the browser, and in the page, there are few options tab available for user to choose what to perform. 
     - Signal Overview tab
     - Signal Statuses tab
     - Signal files searching tab
   - in the Signal Overview tab, it displays important info to user via the db connection configured in the admin page for FAI categories, such as
     - show the last id of ffhistory
     - show the last id of ffpackagehistory
     - show the last id of ffproductionorderhistory